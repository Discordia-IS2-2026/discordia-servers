import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { EmojiMemberRoles } from './emoji-permission-checker.js';
import { benefitsForBoosts, countActiveBoosts } from '../boosts/boost-levels.js';

const EMOJI_SELECT = {
  id: true,
  serverId: true,
  name: true,
  url: true,
  animated: true,
  createdBy: true,
  createdAt: true,
} as const;

export interface NewEmoji {
  serverId: string;
  name: string;
  objectKey: string;
  url: string;
  contentType: string;
  sizeBytes: number;
  animated: boolean;
  createdBy: string;
}

export class EmojisTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findServer(serverId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: { id: true, ownerId: true, suspendedAt: true },
    });
  }

  async findMemberRoles(serverId: string, userId: string): Promise<EmojiMemberRoles> {
    const membership = await this.tx.membership.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: {
        roles: {
          where: { role: { serverId } },
          select: { role: { select: { permissions: true } } },
        },
      },
    });
    return membership ? membership.roles.map(({ role }) => role) : null;
  }

  listActive(serverId: string) {
    return this.tx.serverEmoji.findMany({
      where: { serverId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: EMOJI_SELECT,
    });
  }

  /** Cupo de emojis según el nivel de boost del servidor. */
  async capacity(serverId: string): Promise<number> {
    return benefitsForBoosts(await countActiveBoosts(this.tx, serverId)).emojiCapacity;
  }

  countActive(serverId: string): Promise<number> {
    return this.tx.serverEmoji.count({ where: { serverId, deletedAt: null } });
  }

  async isNameTaken(serverId: string, name: string): Promise<boolean> {
    const found = await this.tx.serverEmoji.findFirst({
      where: { serverId, deletedAt: null, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    return found !== null;
  }

  create(emoji: NewEmoji) {
    return this.tx.serverEmoji.create({ data: emoji, select: EMOJI_SELECT });
  }

  findActive(serverId: string, emojiId: string) {
    return this.tx.serverEmoji.findFirst({
      where: { id: emojiId, serverId, deletedAt: null },
      select: { id: true },
    });
  }

  async softDelete(emojiId: string, deletedBy: string): Promise<void> {
    await this.tx.serverEmoji.update({
      where: { id: emojiId },
      data: { deletedAt: new Date(), deletedBy },
    });
  }
}

export class EmojisRepository {
  constructor(private readonly db: PrismaClient) {}

  transaction<T>(work: (repository: EmojisTransactionRepository) => Promise<T>): Promise<T> {
    return serializableTransaction(this.db, (tx) => work(new EmojisTransactionRepository(tx)));
  }

  /** Para no borrar un archivo que ya es la imagen de otro emoji. */
  async isObjectKeyUsed(objectKey: string): Promise<boolean> {
    const found = await this.db.serverEmoji.findUnique({
      where: { objectKey },
      select: { id: true },
    });
    return found !== null;
  }

  /** Activos y eliminados: los clientes los necesitan para el contenido histórico. */
  findByIds(ids: readonly string[]) {
    return this.db.serverEmoji.findMany({
      where: { id: { in: [...ids] } },
      select: { ...EMOJI_SELECT, deletedAt: true },
    });
  }

  /**
   * Los que `userId` puede usar ahora: activos, de un servidor no suspendido del
   * que es owner o miembro.
   */
  findUsable(ids: readonly string[], userId: string) {
    return this.db.serverEmoji.findMany({
      where: {
        id: { in: [...ids] },
        deletedAt: null,
        server: {
          suspendedAt: null,
          OR: [{ ownerId: userId }, { memberships: { some: { userId } } }],
        },
      },
      select: { id: true, serverId: true, name: true, animated: true },
    });
  }
}
