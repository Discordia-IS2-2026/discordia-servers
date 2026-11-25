import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { serializableTransaction } from '../../infra/database/transaction.js';
import type { OutboxEventRepository } from '../outbox/outbox-event.repository.js';
import { PrismaOutboxEventRepository } from '../outbox/prisma-outbox-event.repository.js';
import type { ListReportsInput } from './dtos/list-reports.dto.js';
import type { ReportedAttachment } from './message-lookup.js';
import type {
  ReportAuthorityReader,
  ReportMemberRoles,
  ReportReviewerReader,
} from './report-permission-checker.js';

type Client = Prisma.TransactionClient | PrismaClient;

export type NewReport = {
  serverId: string;
  reporterId: string;
  targetType: 'MESSAGE' | 'USER';
  targetUserId: string;
  messageId: string | null;
  channelId: string | null;
  messageContent: string | null;
  /** null en reportes de usuario. */
  messageAttachments: ReportedAttachment[] | null;
  reason: string;
};

const findMemberRoles = async (
  client: Client,
  serverId: string,
  userId: string,
): Promise<ReportMemberRoles> => {
  const membership = await client.membership.findUnique({
    where: { serverId_userId: { serverId, userId } },
    select: {
      roles: {
        where: { role: { serverId } },
        select: { role: { select: { permissions: true } } },
      },
    },
  });
  return membership ? membership.roles.map(({ role }) => role) : null;
};

const findServer = (client: Client, serverId: string) =>
  client.server.findUnique({
    where: { id: serverId },
    select: { id: true, ownerId: true, suspendedAt: true },
  });

const isMember = async (client: Client, serverId: string, userId: string) =>
  (await client.membership.findUnique({
    where: { serverId_userId: { serverId, userId } },
    select: { id: true },
  })) !== null;

export class ReportsTransactionRepository implements ReportReviewerReader {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  findMemberRoles(serverId: string, userId: string): Promise<ReportMemberRoles> {
    return findMemberRoles(this.tx, serverId, userId);
  }

  async findMemberIdsWithAnyPermission(
    serverId: string,
    permissions: readonly string[],
  ): Promise<string[]> {
    const members = await this.tx.membership.findMany({
      where: {
        serverId,
        roles: { some: { role: { serverId, permissions: { hasSome: [...permissions] } } } },
      },
      select: { userId: true },
    });
    return members.map(({ userId }) => userId);
  }

  findServer(serverId: string) {
    return findServer(this.tx, serverId);
  }

  isMember(serverId: string, userId: string) {
    return isMember(this.tx, serverId, userId);
  }

  /** El índice parcial garantiza lo mismo; esto da el 409 sin depender del error de la base. */
  findPendingReport(
    report: Pick<NewReport, 'serverId' | 'reporterId' | 'targetType'> & {
      targetId: string;
    },
  ) {
    return this.tx.serverReport.findFirst({
      where: {
        serverId: report.serverId,
        reporterId: report.reporterId,
        targetType: report.targetType,
        status: 'PENDING',
        ...(report.targetType === 'MESSAGE'
          ? { messageId: report.targetId }
          : { targetUserId: report.targetId, messageId: null }),
      },
      select: { id: true },
    });
  }

  createReport({ messageAttachments, ...data }: NewReport) {
    return this.tx.serverReport.create({
      // Prisma no acepta null en una columna Json: en reportes de usuario queda sin valor.
      data: { ...data, ...(messageAttachments ? { messageAttachments } : {}) },
    });
  }

  findReport(serverId: string, reportId: string) {
    return this.tx.serverReport.findFirst({ where: { id: reportId, serverId } });
  }

  /** Solo cierra si sigue pendiente: count 0 = otro moderador lo cerró antes. */
  closeReport(
    reportId: string,
    status: 'RESOLVED' | 'DISMISSED',
    resolvedBy: string,
    resolvedAt: Date,
  ) {
    return this.tx.serverReport.updateMany({
      where: { id: reportId, status: 'PENDING' },
      data: { status, resolvedBy, resolvedAt },
    });
  }
}

export class ReportsRepository implements ReportAuthorityReader {
  constructor(private readonly db: PrismaClient) {}

  findMemberRoles(serverId: string, userId: string): Promise<ReportMemberRoles> {
    return findMemberRoles(this.db, serverId, userId);
  }

  findServer(serverId: string) {
    return findServer(this.db, serverId);
  }

  isMember(serverId: string, userId: string) {
    return isMember(this.db, serverId, userId);
  }

  // Más nuevos primero: la cola de revisión empieza por lo último que llegó.
  listReports(serverId: string, input: ListReportsInput) {
    return this.db.serverReport.findMany({
      where: {
        serverId,
        status: input.status,
        ...(input.cursor
          ? {
              OR: [
                { createdAt: { lt: input.cursor.createdAt } },
                { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
    });
  }

  transaction<T>(
    work: (repository: ReportsTransactionRepository, outbox: OutboxEventRepository) => Promise<T>,
  ): Promise<T> {
    return serializableTransaction(this.db, (tx) =>
      work(new ReportsTransactionRepository(tx), new PrismaOutboxEventRepository(tx)),
    );
  }
}
