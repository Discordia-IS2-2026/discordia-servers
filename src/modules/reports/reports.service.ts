import { randomUUID } from 'node:crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../http/errors.js';
import type { ReportCreatedEvent, ReportResolvedEvent } from '../outbox/domain-event.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { CreateReportDto } from './dtos/create-report.dto.js';
import {
  encodeReportCursor,
  type ListReportsInput,
  type ListReportsResponseDto,
} from './dtos/list-reports.dto.js';
import { toReportResponse, type ReportResponseDto } from './dtos/report-response.dto.js';
import type { ResolveReportDto } from './dtos/resolve-report.dto.js';
import type { MessageLookup } from './message-lookup.js';
import type { ReportPermissionChecker } from './report-permission-checker.js';
import type { NewReport, ReportsRepository } from './reports.repository.js';

/** code del 409 de CA 2: el cliente lo usa para mostrar el aviso de reporte pendiente. */
export const REPORT_ALREADY_PENDING = 'REPORT_ALREADY_PENDING';
export const REPORT_ALREADY_PENDING_DETAIL = 'you already have a pending report on this content';
export const REPORT_ALREADY_CLOSED = 'REPORT_ALREADY_CLOSED';

/**
 * Si userId puede ver el canal y de qué servidor es; null si el canal no existe.
 * La calcula ChannelsService con los mismos permisos que usa messaging.
 */
export type ChannelAccessCheck = (
  channelId: string,
  userId: string,
) => Promise<{ allowed: boolean; serverId: string } | null>;

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

const alreadyPending = () =>
  new ConflictError(REPORT_ALREADY_PENDING_DETAIL, REPORT_ALREADY_PENDING);

export class ReportsService {
  constructor(
    private readonly repository: ReportsRepository,
    private readonly permissionChecker: ReportPermissionChecker,
    private readonly messages: MessageLookup,
    private readonly channelAccess: ChannelAccessCheck,
  ) {}

  async create(
    serverId: string,
    reporterId: string,
    input: CreateReportDto,
  ): Promise<ReportResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (!(await this.repository.isMember(serverId, reporterId))) {
      throw new ForbiddenError('only members can report in this server');
    }
    assertServerNotSuspended(server);

    // El mensaje vive en messaging: se lee antes de la transacción (no se
    // reintenta una llamada HTTP) y se guarda una copia del texto.
    const report = await this.resolveTarget(serverId, reporterId, input);

    try {
      return await this.repository.transaction(async (repository, outbox) => {
        // Misma foto que la escritura: pudo irse del servidor o suspenderse mientras tanto.
        const current = await repository.findServer(serverId);
        if (!current) throw new NotFoundError('server not found');
        if (!(await repository.isMember(serverId, reporterId))) {
          throw new ForbiddenError('only members can report in this server');
        }
        assertServerNotSuspended(current);

        const targetId = report.messageId ?? report.targetUserId;
        if (await repository.findPendingReport({ ...report, targetId })) throw alreadyPending();

        const created = await repository.createReport(report);
        const event: ReportCreatedEvent = {
          eventId: randomUUID(),
          type: 'report.created',
          occurredAt: created.createdAt,
          payload: {
            reportId: created.id,
            serverId,
            targetType: created.targetType,
            reviewerIds: await this.permissionChecker.reviewerIds(current, repository),
            createdAt: created.createdAt.toISOString(),
          },
        };
        await outbox.append([event]);
        return toReportResponse(created);
      });
    } catch (error) {
      // Dos envíos simultáneos: el índice parcial deja pasar uno solo.
      if (isUniqueViolation(error)) throw alreadyPending();
      throw error;
    }
  }

  private async resolveTarget(
    serverId: string,
    reporterId: string,
    input: CreateReportDto,
  ): Promise<NewReport> {
    if (input.targetType === 'USER') {
      if (input.userId === reporterId) throw new BadRequestError('users cannot report themselves');
      if (!(await this.repository.isMember(serverId, input.userId))) {
        throw new NotFoundError('member not found');
      }
      return {
        serverId,
        reporterId,
        targetType: 'USER',
        targetUserId: input.userId,
        messageId: null,
        channelId: null,
        messageContent: null,
        messageAttachments: null,
        reason: input.reason,
      };
    }

    const message = await this.messages.find(input.messageId);
    // Mismo 404 si el mensaje es de otro servidor o de un canal que no ve:
    // no se confirma que exista.
    const access = message && (await this.channelAccess(message.channelId, reporterId));
    if (!message || !access || access.serverId !== serverId || !access.allowed) {
      throw new NotFoundError('message not found');
    }
    if (message.authorId === reporterId) {
      throw new BadRequestError('users cannot report their own messages');
    }
    return {
      serverId,
      reporterId,
      targetType: 'MESSAGE',
      targetUserId: message.authorId,
      messageId: message.messageId,
      channelId: message.channelId,
      messageContent: message.content,
      messageAttachments: message.attachments,
      reason: input.reason,
    };
  }

  async list(
    serverId: string,
    actorId: string,
    input: ListReportsInput,
  ): Promise<ListReportsResponseDto> {
    const server = await this.repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    if (!(await this.permissionChecker.canReview(actorId, server, this.repository))) {
      throw new ForbiddenError('missing permission to review reports of this server');
    }
    assertServerNotSuspended(server);

    const rows = await this.repository.listReports(serverId, input);
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const last = page.at(-1);

    return {
      data: page.map(toReportResponse),
      nextCursor: hasMore && last ? encodeReportCursor(last) : null,
    };
  }

  resolve(
    serverId: string,
    reportId: string,
    actorId: string,
    input: ResolveReportDto,
  ): Promise<ReportResponseDto> {
    return this.repository.transaction(async (repository, outbox) => {
      const server = await repository.findServer(serverId);
      if (!server) throw new NotFoundError('server not found');
      if (!(await this.permissionChecker.canReview(actorId, server, repository))) {
        throw new ForbiddenError('missing permission to review reports of this server');
      }
      assertServerNotSuspended(server);

      const report = await repository.findReport(serverId, reportId);
      if (!report) throw new NotFoundError('report not found');
      const resolvedAt = new Date();
      if (
        report.status !== 'PENDING' ||
        (await repository.closeReport(reportId, input.status, actorId, resolvedAt)).count === 0
      ) {
        throw new ConflictError('report was already closed', REPORT_ALREADY_CLOSED);
      }

      const event: ReportResolvedEvent = {
        eventId: randomUUID(),
        type: 'report.resolved',
        occurredAt: resolvedAt,
        payload: {
          reportId,
          serverId,
          status: input.status,
          resolvedBy: actorId,
          reviewerIds: await this.permissionChecker.reviewerIds(server, repository),
          resolvedAt: resolvedAt.toISOString(),
        },
      };
      await outbox.append([event]);
      return toReportResponse({
        ...report,
        status: input.status,
        resolvedBy: actorId,
        resolvedAt,
      });
    });
  }
}
