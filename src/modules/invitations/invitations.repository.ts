import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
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
}

export class InvitationsRepository {
  constructor(private readonly db: PrismaClient) {}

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
