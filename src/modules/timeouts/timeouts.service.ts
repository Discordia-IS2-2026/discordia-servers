import { randomUUID } from 'node:crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { BanPermissionChecker } from '../bans/ban-permission-checker.js';
import { BAN_TARGET_ROLE_TOO_HIGH_DETAIL } from '../bans/bans.service.js';
import { RoleBanPermissionChecker } from '../bans/role-ban-permission-checker.js';
import type {
  MemberTimeoutExpiredEvent,
  MemberTimeoutUpdatedEvent,
} from '../outbox/domain-event.js';
import { hasAdministratorRole } from '../roles/effective-permissions.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { SetMemberTimeoutDto } from './dtos/set-member-timeout.dto.js';
import { activeTimeoutUntil } from './member-timeout.js';
import type { TimeoutsRepository, TimeoutsTransactionRepository } from './timeouts.repository.js';

/** GET /servers/{serverId}/members/me/timeout: el aislamiento propio, sin paginar miembros. */
export interface MyMemberTimeoutResponseDto {
  /** Fin del aislamiento vigente (ISO 8601, UTC), o null si no está aislado o ya venció. */
  timedOutUntil: string | null;
}

export interface MemberTimeoutResponseDto {
  userId: string;
  /** Fin del aislamiento (ISO 8601, UTC). */
  until: string;
}

const MISSING_PERMISSION_DETAIL = 'missing permission to time out members of this server';

export const OWNER_CANNOT_BE_TIMED_OUT = 'OWNER_CANNOT_BE_TIMED_OUT';
export const ADMINISTRATOR_CANNOT_BE_TIMED_OUT = 'ADMINISTRATOR_CANNOT_BE_TIMED_OUT';

/**
 * Aislamiento temporal (timeout) de miembros.
 *
 * Usa la misma política de moderación que kick y ban (RoleBanPermissionChecker,
 * inyectable): owner o miembro con un rol ADMINISTRATOR, y solo sobre alguien con
 * un rol estrictamente menor. Además nadie se aísla a sí mismo ni aísla al owner o
 * a un ADMINISTRATOR.
 *
 * Eventos (outbox, misma transacción):
 * - `member.timeout.updated` inmediato al aislar, reemplazar y levantar.
 * - `member.timeout.expired` diferido hasta `until` (CA2), para que voice devuelva
 *   el micrófono y los clientes se actualicen sin intervención.
 * Los dos son solo avisos: los consumidores vuelven a consultar los permisos. Así
 * un `expired` viejo (de un aislamiento que se levantó o se reemplazó por uno más
 * largo) no tiene efecto: la consulta devuelve el estado vigente.
 */
export class MemberTimeoutsService {
  constructor(
    private readonly repository: TimeoutsRepository,
    private readonly moderation: BanPermissionChecker = new RoleBanPermissionChecker(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  set(
    serverId: string,
    actorId: string,
    membershipId: string,
    input: SetMemberTimeoutDto,
  ): Promise<MemberTimeoutResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const { target } = await this.authorize(repository, serverId, actorId, membershipId, true);

      const now = this.now();
      const until = new Date(now.getTime() + input.durationSeconds * 1000);
      await repository.upsertTimeout({
        serverId,
        userId: target.userId,
        until,
        moderatorId: actorId,
        reason: input.reason,
      });

      const updated: MemberTimeoutUpdatedEvent = {
        eventId: randomUUID(),
        type: 'member.timeout.updated',
        occurredAt: now,
        payload: { serverId, userId: target.userId, until: until.toISOString() },
      };
      const expired: MemberTimeoutExpiredEvent = {
        eventId: randomUUID(),
        type: 'member.timeout.expired',
        occurredAt: until,
        payload: { serverId, userId: target.userId },
      };
      await outbox.append([updated]);
      await outbox.appendScheduled(expired, until);

      return { userId: target.userId, until: until.toISOString() };
    });
  }

  /**
   * El aislamiento vigente del propio usuario. Misma regla de acceso que la lista
   * de miembros: solo miembros (el owner tiene Membership), servidor no suspendido.
   * El owner nunca figura aislado (igual que check-membership).
   */
  async mine(serverId: string, userId: string): Promise<MyMemberTimeoutResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    const isOwner = server.ownerId === userId;
    if (!isOwner && !(await this.repository.findMembership(serverId, userId)))
      throw new ForbiddenError('only server members can view their timeout');
    assertServerNotSuspended(server);
    if (isOwner) return { timedOutUntil: null };
    const until = activeTimeoutUntil(
      await this.repository.findTimeout(serverId, userId),
      this.now(),
    );
    return { timedOutUntil: until?.toISOString() ?? null };
  }

  /**
   * Idempotente: 204 aunque no estuviera aislado (o ya hubiera vencido). Lo que
   * se pide es un estado final ("no aislado"), y un 404 sería un falso error
   * cuando el aislamiento vence justo mientras el moderador confirma. Solo avisa
   * con `member.timeout.updated` si había un aislamiento vigente.
   */
  lift(serverId: string, actorId: string, membershipId: string): Promise<void> {
    return this.repository.transaction(async (repository, outbox) => {
      const { target } = await this.authorize(repository, serverId, actorId, membershipId, false);

      const now = this.now();
      const current = await repository.findTimeout(serverId, target.userId);
      if (!current) return;
      await repository.deleteTimeout(
        serverId,
        target.userId,
        activeTimeoutUntil(current, now) ? actorId : null,
      );
      if (!activeTimeoutUntil(current, now)) return;

      const updated: MemberTimeoutUpdatedEvent = {
        eventId: randomUUID(),
        type: 'member.timeout.updated',
        occurredAt: now,
        payload: { serverId, userId: target.userId, until: null },
      };
      await outbox.append([updated]);
    });
  }

  /**
   * Mismas comprobaciones que kick, en el mismo orden. Al levantar no se rechaza
   * a un ADMINISTRATOR: si recibió el rol después de que lo aislaran, alguien con
   * jerarquía superior tiene que poder levantárselo.
   */
  private async authorize(
    repository: TimeoutsTransactionRepository,
    serverId: string,
    actorId: string,
    membershipId: string,
    rejectAdministrators: boolean,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (!(await this.moderation.canListBans(actorId, server, repository)))
      throw new ForbiddenError(MISSING_PERMISSION_DETAIL);
    assertServerNotSuspended(server);

    const target = await repository.findMembershipById(serverId, membershipId);
    if (!target) throw new NotFoundError('membership not found');
    if (target.userId === actorId) throw new BadRequestError('users cannot time out themselves');
    if (target.userId === server.ownerId)
      throw new ConflictError('the server owner cannot be timed out', OWNER_CANNOT_BE_TIMED_OUT);
    if (
      rejectAdministrators &&
      hasAdministratorRole((await repository.findMemberRoles(serverId, target.userId)) ?? [])
    )
      throw new ConflictError(
        'members with ADMINISTRATOR cannot be timed out',
        ADMINISTRATOR_CANNOT_BE_TIMED_OUT,
      );

    const decision = await this.moderation.canBan(actorId, target.userId, server, repository);
    if (!decision.allowed)
      throw new ForbiddenError(
        decision.reason === 'INSUFFICIENT_ROLE_HIERARCHY'
          ? BAN_TARGET_ROLE_TOO_HIGH_DETAIL
          : MISSING_PERMISSION_DETAIL,
      );
    return { server, target };
  }
}
