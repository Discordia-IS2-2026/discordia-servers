import type { ServerReport } from '../../../generated/prisma/client.js';
import { parseReportedAttachments, type ReportedAttachment } from '../message-lookup.js';

export interface ReportResponseDto {
  id: string;
  serverId: string;
  reporterId: string;
  targetType: 'MESSAGE' | 'USER';
  targetUserId: string;
  messageId: string | null;
  channelId: string | null;
  /** Copia del texto al momento de reportar; null en reportes de usuario. */
  messageContent: string | null;
  /**
   * Copia de los adjuntos (imágenes, videos, archivos y GIFs) al momento de
   * reportar; null en reportes de usuario, [] en mensajes sin adjuntos o
   * reportados antes de que se guardaran.
   */
  messageAttachments: ReportedAttachment[] | null;
  reason: string;
  status: 'PENDING' | 'RESOLVED' | 'DISMISSED';
  createdAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
}

export const toReportResponse = (row: ServerReport): ReportResponseDto => ({
  id: row.id,
  serverId: row.serverId,
  reporterId: row.reporterId,
  targetType: row.targetType,
  targetUserId: row.targetUserId,
  messageId: row.messageId,
  channelId: row.channelId,
  messageContent: row.messageContent,
  messageAttachments:
    row.targetType === 'MESSAGE' ? parseReportedAttachments(row.messageAttachments) : null,
  reason: row.reason,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  resolvedBy: row.resolvedBy,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
});
