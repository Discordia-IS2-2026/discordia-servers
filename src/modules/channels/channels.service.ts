import { effectivePermissions } from '../roles/effective-permissions.js';
import type { Channel } from '../../generated/prisma/client.js';
import { effectiveChannelPermissions } from '../roles/effective-channel-permissions.js';
import { requireServerAdministration } from '../roles/server-administration.js';
import {
  PERMISSION_ADMINISTRATOR,
  PERMISSION_SEND_MESSAGES,
  PERMISSION_VIEW_CHANNEL,
  areChannelPermissionsCompatible,
  permissionsForChannelType,
  type ChannelPermissionType,
} from '../roles/permissions.js';
import type {
  ChannelRolePermissionsInput,
  ChannelRolePermissionsResponseDto,
  ChannelPermissionsResponseDto,
} from './dtos/channel-role-permissions.dto.js';
import { channelDeletedEvent } from '../outbox/deletion-events.js';
import { serverOrderUpdatedEvent } from '../outbox/server-order-events.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import { assertServerNotSuspended, isServerSuspended } from '../servers/server-suspension.js';
import { activeTimeoutUntil, withoutTimedOutPermissions } from '../timeouts/member-timeout.js';
import type { ChannelsRepository, ChannelsTransactionRepository } from './channels.repository.js';
import type {
  CheckMembershipInput,
  CheckMembershipResponseDto,
} from './dtos/check-membership.dto.js';
import type {
  ChannelVisibilityInput,
  ChannelVisibilityResponseDto,
} from './dtos/channel-visibility.dto.js';
import type {
  UserVisibleChannelsInput,
  UserVisibleChannelsResponseDto,
} from './dtos/user-visible-channels.dto.js';
import {
  toChannelResponse,
  type ChannelResponseDto,
  type VisibleChannelResponseDto,
} from './dtos/channel-response.dto.js';
import type { CreateChannelInput } from './dtos/create-channel.dto.js';
import type { UpdateChannelInput } from './dtos/update-channel.dto.js';
import type { CreateThreadInput, ThreadResponseDto } from './dtos/thread.dto.js';
import { toThreadResponse } from './dtos/thread.dto.js';
import type { UpdateThreadInput } from './dtos/update-thread.dto.js';
import {
  MAX_PERMISSIONS_VERSION,
  type BatchChannelPermissionsInput,
} from './dtos/batch-channel-permissions.dto.js';

const versionConflict = () =>
  new ConflictError(
    'channel permissions changed; reload the configuration before saving',
    'CHANNEL_PERMISSIONS_VERSION_CONFLICT',
  );
const samePermissions = (a: readonly string[], b: readonly string[]): boolean =>
  JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());

/**
 * Estado de resuelto, estilo Stack Overflow: destacar una respuesta deja el hilo
 * resuelto, y volver a abrirlo quita la respuesta destacada. messaging no se
 * consulta: los clientes resaltan el mensaje si lo encuentran en el hilo.
 */
const threadResolution = (
  thread: { resolved: boolean; resolvedAt: Date | null; acceptedMessageId: string | null },
  input: UpdateThreadInput,
): { resolved?: boolean; resolvedAt?: Date | null; acceptedMessageId?: string | null } => {
  const resolved =
    input.resolved ?? (typeof input.acceptedMessageId === 'string' ? true : undefined);
  if (resolved === undefined) return {};
  if (!resolved) return { resolved: false, resolvedAt: null, acceptedMessageId: null };
  // Re-marcar un hilo ya resuelto (p. ej. cambiar la respuesta) conserva la fecha.
  return {
    resolved: true,
    resolvedAt: thread.resolved && thread.resolvedAt ? thread.resolvedAt : new Date(),
  };
};

/**
 * Avisos del cambio de resolución: destacar una respuesta nueva (aunque eso
 * también resuelva el hilo) da un solo aviso; quitar el destacado no da ninguno.
 */
const threadResolutionEvents = (
  thread: { resolved: boolean; acceptedMessageId: string | null },
  next: { resolved?: boolean; acceptedMessageId?: string | null },
): { kind: 'RESOLVED' | 'ANSWER_ACCEPTED' | 'REOPENED'; messageId: string | null }[] => {
  const resolved = next.resolved ?? thread.resolved;
  if (thread.resolved && !resolved) return [{ kind: 'REOPENED', messageId: null }];
  const accepted =
    next.acceptedMessageId === undefined ? thread.acceptedMessageId : next.acceptedMessageId;
  if (accepted && accepted !== thread.acceptedMessageId)
    return [{ kind: 'ANSWER_ACCEPTED', messageId: accepted }];
  if (!thread.resolved && resolved) return [{ kind: 'RESOLVED', messageId: null }];
  return [];
};

export class ChannelsService {
  constructor(
    private readonly repository: ChannelsRepository,
    /** Reloj para comparar el fin de un aislamiento; inyectable en tests. */
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Aislamiento vigente del usuario, o null. El owner nunca está aislado (no se
   * lo puede aislar; una fila previa a una transferencia de ownership no aplica).
   */
  private async activeTimeout(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
    isOwner: boolean,
  ): Promise<Date | null> {
    if (isOwner) return null;
    return activeTimeoutUntil(await repository.findMemberTimeout(serverId, userId), this.now());
  }

  /** Same owner-or-ADMINISTRATOR rule as the server settings (see requireServerAdministration). */
  private requireChannelAdministration(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
  ) {
    return requireServerAdministration(
      repository,
      serverId,
      userId,
      'only the server owner or an administrator can manage channels',
    );
  }

  private async requirePermissionAdministration(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
    channelId: string,
    roleId?: string,
  ) {
    await this.requireChannelAdministration(repository, serverId, userId);
    const channel = await repository.findChannel(channelId);
    if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
    if (channel.type === 'THREAD')
      throw new BadRequestError('thread permissions are inherited from the parent channel');
    if (roleId !== undefined) {
      const role = await repository.findRole(roleId);
      if (!role || role.serverId !== serverId) throw new NotFoundError('role not found');
    }
    return channel;
  }

  listRolePermissions(
    serverId: string,
    channelId: string,
    userId: string,
  ): Promise<ChannelPermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      const channel = await this.requirePermissionAdministration(
        repository,
        serverId,
        userId,
        channelId,
      );
      return this.permissionsSnapshot(
        repository,
        serverId,
        channelId,
        channel.type,
        channel.permissionsVersion,
      );
    });
  }

  private async permissionsSnapshot(
    repository: ChannelsTransactionRepository,
    serverId: string,
    channelId: string,
    channelType: ChannelPermissionType,
    version: number,
  ): Promise<ChannelPermissionsResponseDto> {
    const roles = await repository.listRolesWithChannelPermissions(serverId, channelId);
    return {
      channelId,
      channelType,
      version,
      availablePermissions: permissionsForChannelType(channelType),
      data: roles.map((role) => ({
        channelId,
        roleId: role.id,
        name: role.name,
        position: role.position,
        configured: role.channelPermissions.length > 0,
        allow: role.channelPermissions[0]?.allow ?? [],
        deny: role.channelPermissions[0]?.deny ?? [],
      })),
    };
  }

  private validateChannelPermissions(
    type: ChannelPermissionType,
    input: ChannelRolePermissionsInput,
  ) {
    if (!areChannelPermissionsCompatible(type, [...input.allow, ...input.deny]))
      throw new BadRequestError(
        `allow and deny may only contain ${permissionsForChannelType(type).join(', ')} for ${type} channels`,
      );
  }

  private async advanceVersion(
    repository: ChannelsTransactionRepository,
    channelId: string,
    version: number,
  ) {
    if (version >= MAX_PERMISSIONS_VERSION)
      throw new ConflictError(
        'channel permissions version is exhausted',
        'CHANNEL_PERMISSIONS_VERSION_EXHAUSTED',
      );
    if ((await repository.advancePermissionsVersion(channelId, version)).count !== 1)
      throw versionConflict();
    return version + 1;
  }

  batchRolePermissions(
    serverId: string,
    channelId: string,
    userId: string,
    input: BatchChannelPermissionsInput,
  ): Promise<ChannelPermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      const channel = await this.requirePermissionAdministration(
        repository,
        serverId,
        userId,
        channelId,
      );
      if (channel.permissionsVersion !== input.expectedVersion) throw versionConflict();
      const roleIds = input.changes.map((change) => change.roleId);
      const roles = await repository.findRoles(serverId, roleIds);
      if (roles.length !== roleIds.length) throw new NotFoundError('role not found');
      for (const change of input.changes) {
        if (!('reset' in change)) this.validateChannelPermissions(channel.type, change);
      }
      const existing = await repository.findChannelRolePermissions(channelId, serverId, roleIds);
      const byRole = new Map(existing.map((row) => [row.roleId, row]));
      const changes = input.changes.filter((change) => {
        const current = byRole.get(change.roleId);
        return 'reset' in change
          ? current !== undefined
          : !current ||
              !samePermissions(current.allow, change.allow) ||
              !samePermissions(current.deny, change.deny);
      });
      let version = channel.permissionsVersion;
      if (changes.length > 0) {
        // CAS is shared with individual writers. Serializable retries reread authorization/version.
        version = await this.advanceVersion(repository, channelId, version);
        for (const change of changes) {
          if ('reset' in change)
            await repository.deleteRolePermissionOverride(channelId, change.roleId);
          else
            await repository.putRolePermissionOverride(
              channelId,
              change.roleId,
              serverId,
              { allow: change.allow, deny: change.deny },
              channel.type,
            );
        }
      }
      return this.permissionsSnapshot(repository, serverId, channelId, channel.type, version);
    });
  }

  getRolePermissions(
    serverId: string,
    channelId: string,
    roleId: string,
    userId: string,
  ): Promise<ChannelRolePermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      await this.requirePermissionAdministration(repository, serverId, userId, channelId, roleId);
      const override = await repository.findRolePermissionOverride(channelId, roleId);
      return { channelId, roleId, allow: override?.allow ?? [], deny: override?.deny ?? [] };
    });
  }

  putRolePermissions(
    serverId: string,
    channelId: string,
    roleId: string,
    userId: string,
    input: ChannelRolePermissionsInput,
  ): Promise<ChannelRolePermissionsResponseDto> {
    return this.repository.transaction(async (repository) => {
      const channel = await this.requirePermissionAdministration(
        repository,
        serverId,
        userId,
        channelId,
        roleId,
      );
      this.validateChannelPermissions(channel.type, input);
      const current = await repository.findRolePermissionOverride(channelId, roleId);
      if (
        current &&
        samePermissions(current.allow, input.allow) &&
        samePermissions(current.deny, input.deny)
      )
        return { channelId, roleId, allow: input.allow, deny: input.deny };
      await this.advanceVersion(repository, channelId, channel.permissionsVersion);
      const override = await repository.putRolePermissionOverride(
        channelId,
        roleId,
        serverId,
        input,
        channel.type,
      );
      return { channelId, roleId, allow: override.allow, deny: override.deny };
    });
  }

  deleteRolePermissions(
    serverId: string,
    channelId: string,
    roleId: string,
    userId: string,
  ): Promise<void> {
    return this.repository.transaction(async (repository) => {
      const channel = await this.requirePermissionAdministration(
        repository,
        serverId,
        userId,
        channelId,
        roleId,
      );
      if (await repository.findRolePermissionOverride(channelId, roleId)) {
        await this.advanceVersion(repository, channelId, channel.permissionsVersion);
        await repository.deleteRolePermissionOverride(channelId, roleId);
      }
    });
  }

  private async findServerForMember(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    const isOwner = server.ownerId === userId;
    const membership = isOwner ? null : await repository.findMembershipWithRoles(serverId, userId);
    return { server, isMember: isOwner || membership !== null, isOwner, membership };
  }

  private async permissionChannel(
    repository: ChannelsTransactionRepository,
    channel: Channel,
  ): Promise<Channel | null> {
    return channel.parentChannelId ? repository.findChannel(channel.parentChannelId) : channel;
  }

  private async actorPermissionContext(
    repository: ChannelsTransactionRepository,
    server: { defaultPermissions: readonly string[] },
    serverId: string,
    userId: string,
    isOwner: boolean,
    membership: {
      roles: readonly { role: { id: string; permissions: readonly string[] } }[];
    } | null,
    permissionChannelId: string,
  ) {
    const roles = membership?.roles.map(({ role }) => role) ?? [];
    const basePermissions = effectivePermissions({
      isOwner,
      roles,
      serverDefaults: server.defaultPermissions,
    });
    const roleIds = roles.map((role) => role.id);
    const overrides =
      !isOwner && !basePermissions.includes(PERMISSION_ADMINISTRATOR) && roleIds.length > 0
        ? await repository.findChannelRolePermissions(permissionChannelId, serverId, roleIds)
        : [];
    const timedOutUntil = await this.activeTimeout(repository, serverId, userId, isOwner);
    return { isOwner, basePermissions, overrides, timedOutUntil };
  }

  private permissionsFromContext(
    context: {
      isOwner: boolean;
      basePermissions: readonly string[];
      overrides: readonly {
        roleId: string;
        position: number;
        allow: readonly string[];
        deny: readonly string[];
      }[];
      timedOutUntil: Date | null;
    },
    channel: { archived?: boolean },
  ): string[] {
    const permissions = withoutTimedOutPermissions(
      effectiveChannelPermissions({
        isOwner: context.isOwner,
        basePermissions: context.basePermissions,
        channelRolePermissions: context.overrides,
      }),
      context.timedOutUntil,
    );
    // Un hilo archivado queda de solo lectura, salvo para el owner/ADMINISTRATOR,
    // que puede desarchivarlo.
    if (
      channel.archived &&
      !context.isOwner &&
      !context.basePermissions.includes(PERMISSION_ADMINISTRATOR)
    )
      return permissions.filter((permission) => permission !== PERMISSION_SEND_MESSAGES);
    return permissions;
  }

  // Lo consultan messaging (REST y handshake WS) y voice. Un servidor suspendido
  // responde 200 { allowed: false }: esos clientes solo entienden 200/403, y un
  // código nuevo los haría fallar con 5xx en vez de negar el acceso.
  checkMembership(input: CheckMembershipInput): Promise<CheckMembershipResponseDto> {
    return this.repository.transaction(async (repository) => {
      const channel = await repository.findChannel(input.channelId);
      if (!channel) throw new NotFoundError('channel not found');
      const server = await repository.findServer(channel.serverId);
      if (!server) throw new NotFoundError('server not found');
      const isOwner = server.ownerId === input.userId;
      const membership = isOwner
        ? null
        : await repository.findMembershipWithRoles(channel.serverId, input.userId);
      // Los defaults del servidor son para sus miembros, no para cualquiera que
      // conozca el channelId. Sin membership (y sin ser owner) no hay acceso.
      if ((!isOwner && !membership) || isServerSuspended(server)) {
        return {
          allowed: false,
          serverId: channel.serverId,
          channelType: channel.type,
          permissions: [],
          blockedWords: [],
        };
      }
      // Los hilos heredan los overrides de su canal padre.
      const permissionChannel = await this.permissionChannel(repository, channel);
      if (!permissionChannel) {
        return {
          allowed: false,
          serverId: channel.serverId,
          channelType: channel.type,
          permissions: [],
          blockedWords: [],
        };
      }
      const context = await this.actorPermissionContext(
        repository,
        server,
        channel.serverId,
        input.userId,
        isOwner,
        membership,
        permissionChannel.id || input.channelId,
      );
      // Un aislamiento vigente quita SEND_MESSAGES/MENTION_* después de resolver
      // todo (ver withoutTimedOutPermissions); VIEW_CHANNEL y CONNECT_VOICE quedan.
      const permissions = this.permissionsFromContext(context, channel);
      const allowed = permissions.includes(PERMISSION_VIEW_CHANNEL);
      return {
        allowed,
        serverId: channel.serverId,
        channelType: channel.type,
        permissions,
        blockedWords: allowed ? server.blockedWords : [],
        ...(context.timedOutUntil ? { timedOutUntil: context.timedOutUntil.toISOString() } : {}),
        // Solo a quien ve el canal; messaging los usa al reenviar un mensaje.
        ...(allowed && server.name ? { serverName: server.name } : {}),
        ...(allowed && channel.name ? { channelName: channel.name } : {}),
        // Solo en hilos: notifications le aplica las preferencias de su canal.
        ...(channel.parentChannelId ? { parentChannelId: channel.parentChannelId } : {}),
      };
    });
  }

  // checkMembership para muchos usuarios a la vez (lo usa notifications antes de
  // avisar de un mensaje). Mismas reglas: sin membership o con el servidor
  // suspendido no se ve; owner y ADMINISTRATOR ven todo.
  channelVisibility(input: ChannelVisibilityInput): Promise<ChannelVisibilityResponseDto> {
    return this.repository.transaction(async (repository) => {
      const channel = await repository.findChannel(input.channelId);
      if (!channel) throw new NotFoundError('channel not found');
      const server = await repository.findServer(channel.serverId);
      if (!server) throw new NotFoundError('server not found');
      const result = { channelId: channel.id, serverId: channel.serverId };
      if (input.userIds.length === 0 || isServerSuspended(server)) {
        return { ...result, visibleUserIds: [] };
      }

      const memberships = await repository.findMembershipsWithRoles(
        channel.serverId,
        input.userIds.filter((userId) => userId !== server.ownerId),
      );
      // Los hilos heredan los overrides del canal padre.
      const permissionChannel = await this.permissionChannel(repository, channel);
      if (!permissionChannel) return { ...result, visibleUserIds: [] };
      const members = new Map(
        memberships.map(({ userId, roles }) => {
          const memberRoles = roles.map(({ role }) => role);
          const basePermissions = effectivePermissions({
            isOwner: false,
            roles: memberRoles,
            serverDefaults: server.defaultPermissions,
          });
          return [userId, { basePermissions, roleIds: memberRoles.map((role) => role.id) }];
        }),
      );
      // Una sola lectura de overrides para la unión de roles de los que no son admin.
      const roleIds = new Set(
        [...members.values()].flatMap(({ basePermissions, roleIds }) =>
          basePermissions.includes(PERMISSION_ADMINISTRATOR) ? [] : roleIds,
        ),
      );
      const overrides =
        roleIds.size > 0
          ? await repository.findChannelRolePermissions(
              permissionChannel.id || channel.id,
              channel.serverId,
              [...roleIds],
            )
          : [];

      const visibleUserIds = input.userIds.filter((userId) => {
        if (userId === server.ownerId) return true;
        const member = members.get(userId);
        if (!member) return false;
        const memberRoles = new Set(member.roleIds);
        return effectiveChannelPermissions({
          isOwner: false,
          basePermissions: member.basePermissions,
          channelRolePermissions: overrides.filter((override) => memberRoles.has(override.roleId)),
        }).includes(PERMISSION_VIEW_CHANNEL);
      });
      return { ...result, visibleUserIds };
    });
  }

  // channelVisibility al revés: un usuario y muchos canales (lo usa notifications para
  // no contar como sin leer lo que no ve). Mismas reglas: sin membership o con el
  // servidor suspendido no se ve; owner y ADMINISTRATOR ven todo; un hilo hereda los
  // overrides de su canal padre. Los canales pueden ser de varios servidores.
  userVisibleChannels(input: UserVisibleChannelsInput): Promise<UserVisibleChannelsResponseDto> {
    return this.repository.transaction(async (repository) => {
      const result = { userId: input.userId };
      if (input.channelIds.length === 0) return { ...result, visibleChannelIds: [] };

      const channels = await repository.findChannels(input.channelIds);
      // Los hilos se resuelven con el canal padre: los que no vinieron, en una lectura.
      const loaded = new Map(channels.map((channel) => [channel.id, channel]));
      const missingParents = [
        ...new Set(
          channels
            .map((channel) => channel.parentChannelId)
            .filter((id): id is string => id !== null && !loaded.has(id)),
        ),
      ];
      for (const parent of missingParents.length > 0
        ? await repository.findChannels(missingParents)
        : [])
        loaded.set(parent.id, parent);
      const permissionChannelOf = (channel: Channel): Channel | undefined =>
        channel.parentChannelId ? loaded.get(channel.parentChannelId) : channel;

      const visible = new Set<string>();
      const byServer = new Map<string, Channel[]>();
      for (const channel of channels) {
        byServer.set(channel.serverId, [...(byServer.get(channel.serverId) ?? []), channel]);
      }
      for (const [serverId, serverChannels] of byServer) {
        const server = await repository.findServer(serverId);
        if (!server || isServerSuspended(server)) continue;
        if (server.ownerId === input.userId) {
          serverChannels.forEach((channel) => visible.add(channel.id));
          continue;
        }
        const membership = await repository.findMembershipWithRoles(serverId, input.userId);
        if (!membership) continue;
        const roles = membership.roles.map(({ role }) => role);
        const basePermissions = effectivePermissions({
          isOwner: false,
          roles,
          serverDefaults: server.defaultPermissions,
        });
        if (basePermissions.includes(PERMISSION_ADMINISTRATOR)) {
          serverChannels.forEach((channel) => visible.add(channel.id));
          continue;
        }
        const permissionChannelIds = [
          ...new Set(
            serverChannels
              .map((channel) => permissionChannelOf(channel)?.id)
              .filter((id): id is string => id !== undefined),
          ),
        ];
        const roleIds = roles.map((role) => role.id);
        const overrides =
          roleIds.length > 0 && permissionChannelIds.length > 0
            ? await repository.findChannelsRolePermissions(permissionChannelIds, serverId, roleIds)
            : [];
        for (const channel of serverChannels) {
          const permissionChannel = permissionChannelOf(channel);
          if (!permissionChannel) continue;
          const canView = effectiveChannelPermissions({
            isOwner: false,
            basePermissions,
            channelRolePermissions: overrides.filter(
              (override) => override.channelId === permissionChannel.id,
            ),
          }).includes(PERMISSION_VIEW_CHANNEL);
          if (canView) visible.add(channel.id);
        }
      }
      return {
        ...result,
        visibleChannelIds: input.channelIds.filter((channelId) => visible.has(channelId)),
      };
    });
  }

  private async requireTextChannel(
    repository: ChannelsTransactionRepository,
    serverId: string,
    channelId: string,
  ) {
    const channel = await repository.findChannel(channelId);
    if (
      !channel ||
      channel.serverId !== serverId ||
      channel.type !== 'TEXT' ||
      channel.parentChannelId !== null
    )
      throw new NotFoundError('channel not found');
    return channel;
  }

  private async requireThread(
    repository: ChannelsTransactionRepository,
    serverId: string,
    threadId: string,
  ) {
    const thread = await repository.findChannel(threadId);
    if (
      !thread ||
      thread.serverId !== serverId ||
      thread.type !== 'THREAD' ||
      !thread.parentChannelId ||
      !thread.ownerId
    )
      throw new NotFoundError('thread not found');
    return thread;
  }

  private async threadPermissionContext(
    repository: ChannelsTransactionRepository,
    serverId: string,
    userId: string,
    parentChannelId: string,
  ) {
    const { server, isMember, isOwner, membership } = await this.findServerForMember(
      repository,
      serverId,
      userId,
    );
    if (!isMember) throw new ForbiddenError('only server members can view threads');
    assertServerNotSuspended(server);
    return {
      server,
      context: await this.actorPermissionContext(
        repository,
        server,
        serverId,
        userId,
        isOwner,
        membership,
        parentChannelId,
      ),
    };
  }

  listThreads(
    serverId: string,
    parentChannelId: string,
    userId: string,
    includeArchived: boolean,
  ): Promise<ThreadResponseDto[]> {
    return this.repository.transaction(async (repository) => {
      const parent = await this.requireTextChannel(repository, serverId, parentChannelId);
      const { context } = await this.threadPermissionContext(
        repository,
        serverId,
        userId,
        parent.id,
      );
      if (!this.permissionsFromContext(context, parent).includes(PERMISSION_VIEW_CHANNEL))
        throw new ForbiddenError('only members who can view the channel can view its threads');
      const threads = await repository.listThreads(serverId, parent.id, includeArchived);
      return threads.map((thread) =>
        toThreadResponse(thread, this.permissionsFromContext(context, thread)),
      );
    });
  }

  getThread(serverId: string, threadId: string, userId: string): Promise<ThreadResponseDto> {
    return this.repository.transaction(async (repository) => {
      const thread = await this.requireThread(repository, serverId, threadId);
      const { context } = await this.threadPermissionContext(
        repository,
        serverId,
        userId,
        thread.parentChannelId!,
      );
      const permissions = this.permissionsFromContext(context, thread);
      if (!permissions.includes(PERMISSION_VIEW_CHANNEL))
        throw new ForbiddenError('only members who can view the channel can view its threads');
      const [renames, resolutionEvents] = await Promise.all([
        repository.listThreadRenames(thread.id),
        repository.listThreadResolutionEvents(thread.id),
      ]);
      return toThreadResponse(thread, permissions, renames, resolutionEvents);
    });
  }

  createThread(
    serverId: string,
    parentChannelId: string,
    userId: string,
    input: CreateThreadInput,
  ): Promise<ThreadResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const parent = await this.requireTextChannel(repository, serverId, parentChannelId);
      const { context } = await this.threadPermissionContext(
        repository,
        serverId,
        userId,
        parent.id,
      );
      const parentPermissions = this.permissionsFromContext(context, parent);
      if (
        !parentPermissions.includes(PERMISSION_VIEW_CHANNEL) ||
        !parentPermissions.includes(PERMISSION_SEND_MESSAGES)
      )
        throw new ForbiddenError('sending messages in the channel is required to create a thread');
      const thread = await repository.createThread(serverId, {
        name: input.name,
        parentChannelId: parent.id,
        ownerId: userId,
        sourceMessageId: input.sourceMessageId,
      });
      // Los clientes del servidor recargan los hilos y muestran el aviso
      // "X inició un hilo" en el canal padre.
      await outbox.append([serverOrderUpdatedEvent(serverId)]);
      return toThreadResponse(thread, this.permissionsFromContext(context, thread));
    });
  }

  updateThread(
    serverId: string,
    threadId: string,
    userId: string,
    input: UpdateThreadInput,
  ): Promise<ThreadResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const thread = await this.requireThread(repository, serverId, threadId);
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      // Renombrar y archivar (o desarchivar) es solo de quien inició el hilo:
      // ni el owner del servidor ni un ADMINISTRATOR pueden hacerlo por él.
      if (thread.ownerId !== userId)
        throw new ForbiddenError(
          'only the member who started the thread can rename, archive or resolve it',
        );
      assertServerNotSuspended(server);
      // Cada cambio de nombre queda como aviso del sistema dentro del hilo.
      if (input.name !== undefined && input.name !== thread.name)
        await repository.createThreadRename({ threadId, actorId: userId, name: input.name });
      const archivedAt =
        input.archived === undefined
          ? undefined
          : input.archived
            ? (thread.archivedAt ?? new Date())
            : null;
      const resolution = threadResolution(thread, input);
      // Resolver, destacar una respuesta y reabrir quedan como avisos dentro del hilo.
      const resolutionEvents = threadResolutionEvents(thread, { ...input, ...resolution });
      if (resolutionEvents.length)
        await repository.createThreadResolutionEvents(
          resolutionEvents.map((event) => ({ ...event, threadId, actorId: userId })),
        );
      const updated = await repository.updateThread(threadId, {
        ...input,
        ...(archivedAt !== undefined ? { archivedAt } : {}),
        ...resolution,
      });
      await outbox.append([serverOrderUpdatedEvent(serverId)]);
      const { context } = await this.threadPermissionContext(
        repository,
        serverId,
        userId,
        updated.parentChannelId!,
      );
      return toThreadResponse(updated, this.permissionsFromContext(context, updated));
    });
  }

  deleteThread(serverId: string, threadId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository, outbox) => {
      const thread = await this.requireThread(repository, serverId, threadId);
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (thread.ownerId !== userId)
        await this.requireChannelAdministration(repository, serverId, userId);
      assertServerNotSuspended(server);
      await repository.delete(threadId);
      await outbox.append([
        channelDeletedEvent(serverId, threadId, userId, new Date(), thread.createdAt),
      ]);
    });
  }

  list(serverId: string, userId: string): Promise<VisibleChannelResponseDto[]> {
    return this.repository.transaction(async (repository) => {
      const { server, isMember, isOwner, membership } = await this.findServerForMember(
        repository,
        serverId,
        userId,
      );
      if (!isMember) throw new ForbiddenError('only server members can view channels');
      assertServerNotSuspended(server);
      const roles = membership?.roles.map(({ role }) => role) ?? [];
      const basePermissions = effectivePermissions({
        isOwner,
        roles,
        serverDefaults: server.defaultPermissions,
      });
      const [channels, overrides, timedOutUntil] = await Promise.all([
        repository.list(serverId),
        !isOwner && !basePermissions.includes(PERMISSION_ADMINISTRATOR) && roles.length > 0
          ? repository.findServerChannelRolePermissions(
              serverId,
              roles.map((role) => role.id),
            )
          : [],
        this.activeTimeout(repository, serverId, userId, isOwner),
      ]);
      const byChannel = new Map<string, typeof overrides>();
      for (const override of overrides) {
        const grouped = byChannel.get(override.channelId) ?? [];
        grouped.push(override);
        byChannel.set(override.channelId, grouped);
      }
      return channels.flatMap((channel) => {
        // Mismo recorte que check-membership: los clientes deshabilitan el envío
        // cuando effectivePermissions no trae SEND_MESSAGES.
        const permissions = withoutTimedOutPermissions(
          effectiveChannelPermissions({
            isOwner,
            basePermissions,
            channelRolePermissions: byChannel.get(channel.id) ?? [],
          }),
          timedOutUntil,
        );
        return permissions.includes(PERMISSION_VIEW_CHANNEL)
          ? [{ ...toChannelResponse(channel), effectivePermissions: permissions }]
          : [];
      });
    });
  }

  delete(serverId: string, channelId: string, userId: string): Promise<void> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can delete channels');
      assertServerNotSuspended(server);
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
      // Messaging guarda los mensajes por channelId: los hilos también necesitan
      // su propio channel.deleted antes de que el ON DELETE CASCADE los borre.
      const threads = channel.type === 'TEXT' ? await repository.listThreadIds(channelId) : [];
      await repository.delete(channelId);
      if (channel.type !== 'THREAD') {
        await repository.closePositionGap(
          { serverId, categoryId: channel.categoryId },
          channel.position,
        );
      }
      const occurredAt = new Date();
      await outbox.append([
        channelDeletedEvent(serverId, channelId, userId, occurredAt, channel.createdAt),
        ...threads.map((thread) =>
          channelDeletedEvent(serverId, thread.id, userId, occurredAt, thread.createdAt),
        ),
      ]);
    });
  }

  update(
    serverId: string,
    channelId: string,
    userId: string,
    input: UpdateChannelInput,
  ): Promise<ChannelResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      await this.requireChannelAdministration(repository, serverId, userId);
      const channel = await repository.findChannel(channelId);
      if (!channel || channel.serverId !== serverId) throw new NotFoundError('channel not found');
      const categoryId = input.categoryId === undefined ? channel.categoryId : input.categoryId;
      const moving = categoryId !== channel.categoryId;
      if (moving && categoryId !== null) {
        const category = await repository.findCategory(categoryId);
        if (!category || category.serverId !== serverId) {
          throw new BadRequestError('category must belong to this server');
        }
      }
      if (input.name !== undefined || moving) {
        const duplicate = await repository.findByName(
          { serverId, categoryId },
          input.name ?? channel.name,
        );
        if (duplicate && duplicate.id !== channelId) {
          throw new ConflictError('a channel with this name already exists in this category');
        }
      }
      if (moving) {
        const endPosition = ((await repository.maxPosition({ serverId, categoryId })) ?? -1) + 1;
        if (endPosition > 2147483647) throw new ConflictError('channel positions are exhausted');
        const position = input.position ?? endPosition;
        if (position > endPosition)
          throw new BadRequestError(`position must be between 0 and ${endPosition}`);
        await repository.closePositionGap(
          { serverId, categoryId: channel.categoryId },
          channel.position,
        );
        if (position < endPosition)
          await repository.shiftPositions({ serverId, categoryId }, position);
        const updated = await repository.update(channelId, { ...input, position });
        await outbox.append([serverOrderUpdatedEvent(serverId)]);
        return toChannelResponse(updated);
      }
      if (input.position !== undefined && input.position !== channel.position) {
        const endPosition = (await repository.maxPosition({ serverId, categoryId })) ?? 0;
        if (input.position > endPosition)
          throw new BadRequestError(`position must be between 0 and ${endPosition}`);
        await repository.shiftRange({ serverId, categoryId }, channel.position, input.position);
      }
      const updated = await repository.update(channelId, input);
      if (input.position !== undefined && input.position !== channel.position) {
        await outbox.append([serverOrderUpdatedEvent(serverId)]);
      }
      return toChannelResponse(updated);
    });
  }

  create(serverId: string, userId: string, input: CreateChannelInput): Promise<ChannelResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (server.ownerId !== userId)
        throw new ForbiddenError('only the server owner can create channels');
      assertServerNotSuspended(server);
      if (input.categoryId !== null) {
        const category = await repository.findCategory(input.categoryId);
        if (!category || category.serverId !== serverId) {
          throw new BadRequestError('category must belong to this server');
        }
      }
      const group = { serverId, categoryId: input.categoryId };
      const duplicate = await repository.findByName(group, input.name);
      if (duplicate)
        throw new ConflictError('a channel with this name already exists in this category');
      const endPosition = ((await repository.maxPosition(group)) ?? -1) + 1;
      if (endPosition > 2147483647) throw new ConflictError('channel positions are exhausted');
      const position = input.position ?? endPosition;
      if (position > endPosition) {
        throw new BadRequestError(`position must be between 0 and ${endPosition}`);
      }
      if (position < endPosition) await repository.shiftPositions(group, position);
      return toChannelResponse(await repository.create(serverId, input, position));
    });
  }
}
