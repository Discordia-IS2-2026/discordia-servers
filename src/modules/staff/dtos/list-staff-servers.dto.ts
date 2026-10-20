import { BadRequestError } from '../../../http/errors.js';
import { createTimestampCursorCodec, parsePageQuery } from '../../../http/pagination.js';
import { serverStatus, type ServerStatus } from '../../servers/server-suspension.js';
import { SERVER_NAME_MAX_LENGTH } from '../../servers/servers.constants.js';
import {
  toStaffServerSuspensionResponse,
  type StaffServerSuspensionResponseDto,
  type StaffServerSuspensionRow,
} from './staff-server-suspension.dto.js';

export const DEFAULT_STAFF_SERVERS_LIMIT = 50;
export const MAX_STAFF_SERVERS_LIMIT = 100;
export const MAX_STAFF_SERVERS_QUERY_LENGTH = SERVER_NAME_MAX_LENGTH;

export type StaffServerStatus = ServerStatus;
const STAFF_SERVER_STATUSES: readonly StaffServerStatus[] = ['active', 'suspended'];

export interface StaffServerCursor {
  createdAt: Date;
  id: string;
}

export interface ListStaffServersInput {
  limit: number;
  cursor: StaffServerCursor | null;
  q: string | null;
  status: StaffServerStatus | null;
}

export interface StaffServerResponseDto {
  id: string;
  name: string;
  iconUrl: string | null;
  ownerId: string;
  memberCount: number;
  createdAt: string;
  status: StaffServerStatus;
  /** Suspensión vigente (null si el servidor está activo). */
  suspension: StaffServerSuspensionResponseDto | null;
}

export interface ListStaffServersResponseDto {
  data: StaffServerResponseDto[];
  nextCursor: string | null;
}

type StaffServerRow = {
  id: string;
  name: string;
  iconUrl: string | null;
  ownerId: string;
  createdAt: Date;
  suspendedAt: Date | null;
  _count: { memberships: number };
  /** Como mucho la suspensión abierta (reactivatedAt null). */
  suspensions: StaffServerSuspensionRow[];
};

const staffServerCursor = createTimestampCursorCodec(
  'createdAt',
  'cursor must be a valid opaque server cursor',
);

export const encodeStaffServerCursor = (row: Pick<StaffServerRow, 'id' | 'createdAt'>): string =>
  staffServerCursor.encode(row.createdAt, row.id);

const parseSearch = (query: URLSearchParams): string | null => {
  const values = query.getAll('q');
  if (values.length > 1) throw new BadRequestError('q must be a single value');
  const q = values[0]?.trim() ?? '';
  if (q.length > MAX_STAFF_SERVERS_QUERY_LENGTH) {
    throw new BadRequestError(`q must be at most ${MAX_STAFF_SERVERS_QUERY_LENGTH} characters`);
  }
  return q === '' ? null : q;
};

const parseStatus = (query: URLSearchParams): StaffServerStatus | null => {
  const values = query.getAll('status');
  if (values.length === 0) return null;
  const status = values[0] as StaffServerStatus;
  if (values.length > 1 || !STAFF_SERVER_STATUSES.includes(status)) {
    throw new BadRequestError('status must be one of: active, suspended');
  }
  return status;
};

export const parseListStaffServers = (query: URLSearchParams): ListStaffServersInput => {
  const page = parsePageQuery(
    query,
    { defaultLimit: DEFAULT_STAFF_SERVERS_LIMIT, maxLimit: MAX_STAFF_SERVERS_LIMIT },
    ['q', 'status'],
  );
  const cursor = page.cursor === null ? null : staffServerCursor.decode(page.cursor);

  return {
    limit: page.limit,
    cursor: cursor && { createdAt: cursor.timestamp, id: cursor.id },
    q: parseSearch(query),
    status: parseStatus(query),
  };
};

export const toStaffServerResponse = (row: StaffServerRow): StaffServerResponseDto => ({
  id: row.id,
  name: row.name,
  iconUrl: row.iconUrl,
  ownerId: row.ownerId,
  memberCount: row._count.memberships,
  createdAt: row.createdAt.toISOString(),
  status: serverStatus(row),
  suspension:
    row.suspendedAt && row.suspensions[0]
      ? toStaffServerSuspensionResponse(row.suspensions[0])
      : null,
});
