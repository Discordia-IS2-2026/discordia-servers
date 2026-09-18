import type { Invitation, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import type { CreateInvitationDto } from './dtos/create-invitation.dto.js';

export class InvitationsTransactionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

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

  async lockByCode(code: string): Promise<Invitation | null> {
    const invitations = await this.tx.$queryRaw<Invitation[]>`
      SELECT
        "id",
        "serverId",
        "code",
        "createdBy",
        "expiresAt",
        "maxUses",
        "uses",
        "revokedAt",
        "createdAt"
      FROM "Invitation"
      WHERE "code" = ${code}
      FOR UPDATE
    `;

    return invitations[0] ?? null;
  }

  findMembership(serverId: string, userId: string) {
    return this.tx.membership.findUnique({ where: { serverId_userId: { serverId, userId } } });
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
          },
        },
      },
    });
  }

  async serverExists(serverId: string): Promise<boolean> {
    return (
      (await this.db.server.findUnique({ where: { id: serverId }, select: { id: true } })) !== null
    );
  }

  transaction<T>(
    work: (
      repository: InvitationsTransactionRepository,
      outbox: OutboxEventRepository,
    ) => Promise<T>,
  ): Promise<T> {
    return this.db.$transaction((tx) =>
      work(new InvitationsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
