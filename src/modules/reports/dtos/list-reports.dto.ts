import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import { createTimestampCursorCodec, parsePageQuery } from '../../../http/pagination.js';
import type { ReportResponseDto } from './report-response.dto.js';

export const DEFAULT_REPORTS_LIMIT = 50;
export const MAX_REPORTS_LIMIT = 100;

export const REPORT_STATUSES = ['PENDING', 'RESOLVED', 'DISMISSED'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface ReportCursor {
  createdAt: Date;
  id: string;
}

export interface ListReportsInput {
  status: ReportStatus;
  limit: number;
  cursor: ReportCursor | null;
}

export interface ListReportsResponseDto {
  data: ReportResponseDto[];
  nextCursor: string | null;
}

const reportCursor = createTimestampCursorCodec(
  'createdAt',
  'cursor must be a valid opaque report cursor',
);

export const encodeReportCursor = (row: { id: string; createdAt: Date }): string =>
  reportCursor.encode(row.createdAt, row.id);

export const parseListReports = (
  serverId: string | undefined,
  query: URLSearchParams,
): { serverId: string; input: ListReportsInput } => {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  const page = parsePageQuery(
    query,
    { defaultLimit: DEFAULT_REPORTS_LIMIT, maxLimit: MAX_REPORTS_LIMIT },
    ['status'],
  );

  const statuses = query.getAll('status');
  if (statuses.length > 1) throw new BadRequestError('status must be a single value');
  const status = statuses[0] ?? 'PENDING';
  if (!REPORT_STATUSES.some((value) => value === status)) {
    throw new BadRequestError('status must be PENDING, RESOLVED or DISMISSED');
  }
  const cursor = page.cursor === null ? null : reportCursor.decode(page.cursor);

  return {
    serverId,
    input: {
      status: status as ReportStatus,
      limit: page.limit,
      cursor: cursor && { createdAt: cursor.timestamp, id: cursor.id },
    },
  };
};
