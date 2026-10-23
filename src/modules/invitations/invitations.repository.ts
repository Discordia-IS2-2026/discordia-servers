import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import type { CreateInvitationDto } from './dtos/create-invitation.dto.js';

export class InvitationsTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findInviteAuthority(serverId: string, userId: string) {
    return this.tx.server.findUnique({
      where: { id: serverId },
      select: {
        ownerId: true,
        defaultPermissions: true,
        memberships: {
          where: { userId },
          select: {
            roles: {
              where: { role: { serverId } },
              select: { role: { select: { permissions: true } } },
            },
          },
        },
      },
    });
  }

  create(serverId: string, createdBy: string, code: string, input: CreateInvitationDto) {
    return this.tx.invitation.create({
      data: {
        serverId,
        createdBy,
        code,
        expiresAt: input.expiresAt,
        maxUses: input.maxUses,
        uses: 0,
        revokedAt: null,
      },
    });
  }

  revokeIfActive(id: string, serverId: string, revokedAt: Date) {
    return this.tx.invitation.updateMany({
      where: { id, serverId, revokedAt: null },
      data: { revokedAt },
    });
  }

  findByServer(id: string, serverId: string) {
    return this.tx.invitation.findFirst({ where: { id, serverId } });
  }

  async findServer(serverId: string) {
    // FOR SHARE (not KEY SHARE) conflicts with an UPDATE of defaultRoleId.
    // Concurrent joins may share the lock; changing the default waits for commit.
    const rows = await this.tx.$queryRaw<
      {
        id: string;
        suspendedAt: Date | null;
        defaultRoleId: string | null;
      }[]
    >`SELECT id, "suspendedAt", "defaultRoleId" FROM "Server" WHERE id = ${serverId} FOR SHARE`;
    return rows[0] ?? null;
  }

  findByCode(code: string) {
    return this.tx.invitation.findUnique({ where: { code } });
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({ where: { serverId_userId: { serverId, userId } } });
  }

  findBan(serverId: string, userId: string) {
    return this.tx.serverBan.findUnique({
      where: { serverId_userId: { serverId, userId } },
      select: { id: true },
    });
  }

  async createMembershipIfAbsent(serverId: string, userId: string) {
    const result = await this.tx.membership.createMany({
      data: { serverId, userId },
      skipDuplicates: true,
    });
    const membership = await this.tx.membership.findUniqueOrThrow({
      where: { serverId_userId: { serverId, userId } },
    });

    return { membership, created: result.count === 1 };
  }

  incrementUses(invitationId: string) {
    return this.tx.invitation.update({
      where: { id: invitationId },
      data: { uses: { increment: 1 } },
    });
  }

  assignDefaultRole(membershipId: string, roleId: string) {
    return this.tx.membershipRole.createMany({
      data: [{ membershipId, roleId }],
      skipDuplicates: true,
    });
  }
}

export class InvitationsRepository {
  constructor(private readonly db: PrismaClient) {}

  findPreviewByCode(code: string) {
    return this.db.invitation.findUnique({
      where: { code },
      select: {
        expiresAt: true,
        maxUses: true,
        uses: true,
        revokedAt: true,
        server: {
          select: {
            id: true,
            name: true,
            iconUrl: true,
            suspendedAt: true,
          },
        },
      },
    });
  }

  findServer(serverId: string) {
    return this.db.server.findUnique({
      where: { id: serverId },
      select: { id: true, suspendedAt: true },
    });
  }

  transaction<T>(
    work: (
      repository: InvitationsTransactionRepository,
      outbox: OutboxEventRepository,
    ) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new InvitationsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
