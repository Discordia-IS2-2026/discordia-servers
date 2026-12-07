import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  HttpError,
  NotFoundError,
} from '../../http/errors.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import {
  EMOJI_CONTENT_TYPES,
  isAnimatedEmojiType,
  isValidEmojiName,
  MAX_EMOJI_BYTES,
} from './custom-emojis.js';
import type { CreateEmojiInput } from './dtos/create-emoji.dto.js';
import type {
  EmojiResponseDto,
  ListEmojisResponseDto,
  ResolvedEmojiDto,
  UsableEmojiDto,
} from './dtos/emoji-response.dto.js';
import type { EmojiPermissionChecker } from './emoji-permission-checker.js';
import type { EmojisRepository, EmojisTransactionRepository } from './emojis.repository.js';
import type { MediaObjects } from './media-objects.js';

export const EMOJI_FORBIDDEN_DETAIL =
  'only the server owner or a member with MANAGE_EMOJIS or ADMINISTRATOR can manage emojis';
export const EMOJI_VIEW_FORBIDDEN_DETAIL = 'you are not a member of this server';
export const EMOJI_NAME_TAKEN = 'emoji_name_taken';
export const EMOJI_CAPACITY_REACHED = 'emoji_capacity_reached';
export const EMOJI_INVALID_FILE = 'emoji_invalid_file';

const MAX_MB = MAX_EMOJI_BYTES / (1024 * 1024);

const unprocessable = (detail: string, code: string) =>
  new HttpError(422, detail, undefined, {}, code);

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

type EmojiRow = {
  id: string;
  serverId: string;
  name: string;
  url: string;
  animated: boolean;
  createdBy: string;
  createdAt: Date;
};

const toDto = (emoji: EmojiRow): EmojiResponseDto => ({
  id: emoji.id,
  serverId: emoji.serverId,
  name: emoji.name,
  url: emoji.url,
  animated: emoji.animated,
  createdBy: emoji.createdBy,
  createdAt: emoji.createdAt.toISOString(),
});

export class EmojisService {
  constructor(
    private readonly repository: EmojisRepository,
    private readonly permissionChecker: EmojiPermissionChecker,
    private readonly media: MediaObjects,
    private readonly mediaPublicBaseUrl: string,
  ) {}

  /** Emojis activos del servidor. Los ve cualquier miembro (y el owner). */
  list(serverId: string, userId: string): Promise<ListEmojisResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      const isOwner = server.ownerId === userId;
      const roles = isOwner ? null : await repository.findMemberRoles(serverId, userId);
      if (!isOwner && roles === null) throw new ForbiddenError(EMOJI_VIEW_FORBIDDEN_DETAIL);
      assertServerNotSuspended(server);
      const emojis = await repository.listActive(serverId);
      return {
        serverId,
        emojis: emojis.map(toDto),
        capacity: await repository.capacity(serverId),
        canManage: this.permissionChecker.canManage(isOwner, roles),
      };
    });
  }

  /**
   * CA1/CA2: el archivo ya está en el storage (presign de media, purpose `emoji`).
   * Se valida contra lo que media guardó de verdad, no contra lo que declara el
   * cliente. Si la carga se rechaza después del permiso, el archivo se borra:
   * no queda nada persistido.
   */
  async create(
    serverId: string,
    userId: string,
    input: CreateEmojiInput,
  ): Promise<EmojiResponseDto> {
    // Sin permiso no se toca el archivo: quien no administra no puede borrar nada.
    await this.repository.transaction((repository) => this.authorize(repository, serverId, userId));
    try {
      if (!isValidEmojiName(input.name)) {
        throw new BadRequestError(
          'name must be 2 to 32 characters long and use only letters, numbers or underscores',
        );
      }
      const name = input.name;
      const file = await this.media.find(input.objectKey);
      if (!file) {
        throw unprocessable('the emoji file was not uploaded', EMOJI_INVALID_FILE);
      }
      if (!EMOJI_CONTENT_TYPES.includes(file.contentType)) {
        throw unprocessable('the emoji must be a PNG, WebP or GIF image', EMOJI_INVALID_FILE);
      }
      if (file.sizeBytes > MAX_EMOJI_BYTES) {
        throw unprocessable(`the emoji must be at most ${MAX_MB} MB`, EMOJI_INVALID_FILE);
      }
      return await this.repository.transaction(async (repository) => {
        // De nuevo adentro de la transacción Serializable: el permiso pudo cambiar
        // y dos cargas a la vez no pueden pasarse de la capacidad.
        await this.authorize(repository, serverId, userId);
        const capacity = await repository.capacity(serverId);
        if ((await repository.countActive(serverId)) >= capacity) {
          throw unprocessable(
            `the server already has the maximum of ${capacity} emojis`,
            EMOJI_CAPACITY_REACHED,
          );
        }
        if (await repository.isNameTaken(serverId, name)) {
          throw new ConflictError(`an emoji named "${name}" already exists`, EMOJI_NAME_TAKEN);
        }
        try {
          return toDto(
            await repository.create({
              serverId,
              name,
              objectKey: input.objectKey,
              url: `${this.mediaPublicBaseUrl}/${input.objectKey}`,
              contentType: file.contentType,
              sizeBytes: file.sizeBytes,
              animated: isAnimatedEmojiType(file.contentType),
              createdBy: userId,
            }),
          );
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          // Índice parcial del nombre, o un objectKey que ya es de otro emoji.
          throw new ConflictError(`an emoji named "${name}" already exists`, EMOJI_NAME_TAKEN);
        }
      });
    } catch (error) {
      if (error instanceof HttpError && error.status !== 503) {
        await this.discardFile(input.objectKey);
      }
      throw error;
    }
  }

  /**
   * CA3: baja lógica. Deja de aparecer y de poder usarse en mensajes y reacciones
   * nuevos, pero la imagen queda en el storage: lo ya enviado se sigue viendo.
   */
  remove(serverId: string, userId: string, emojiId: string): Promise<void> {
    return this.repository.transaction(async (repository) => {
      await this.authorize(repository, serverId, userId);
      const emoji = await repository.findActive(serverId, emojiId);
      if (!emoji) throw new NotFoundError('emoji not found');
      await repository.softDelete(emoji.id, userId);
    });
  }

  /** Para dibujar mensajes y reacciones, incluidos los ya eliminados. */
  async resolve(ids: readonly string[]): Promise<ResolvedEmojiDto[]> {
    const emojis = await this.repository.findByIds(ids);
    return emojis.map((emoji) => ({
      id: emoji.id,
      serverId: emoji.serverId,
      name: emoji.name,
      url: emoji.url,
      animated: emoji.animated,
      available: emoji.deletedAt === null,
    }));
  }

  /** Para messaging: los que `userId` puede usar en un mensaje o reacción nuevos. */
  usable(ids: readonly string[], userId: string): Promise<UsableEmojiDto[]> {
    return this.repository.findUsable(ids, userId);
  }

  // Existencia → permiso → suspensión, como el resto de servers.
  private async authorize(
    repository: EmojisTransactionRepository,
    serverId: string,
    userId: string,
  ): Promise<void> {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    const isOwner = server.ownerId === userId;
    const roles = isOwner ? null : await repository.findMemberRoles(serverId, userId);
    if (!this.permissionChecker.canManage(isOwner, roles)) {
      throw new ForbiddenError(EMOJI_FORBIDDEN_DETAIL);
    }
    assertServerNotSuspended(server);
  }

  private async discardFile(objectKey: string): Promise<void> {
    if (await this.repository.isObjectKeyUsed(objectKey)) return;
    await this.media.delete(objectKey);
  }
}
