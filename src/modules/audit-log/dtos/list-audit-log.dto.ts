import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import {
  createTimestampCursorCodec,
  parsePageQuery,
  type TimestampCursor,
} from '../../../http/pagination.js';

export const AUDIT_LOG_ACTIONS = [
  'SERVER_BANNED',
  'SERVER_UNBANNED',
  'SERVER_KICKED',
  'TIMEOUT_APPLIED',
  'TIMEOUT_REMOVED',
] as const;

export interface ListAuditLogInput {
  limit: number;
  cursor: TimestampCursor | null;
  action?: string;
  actorId?: string | null;
  userId?: string;
  order?: 'asc' | 'desc';
}

export const auditLogCursor = createTimestampCursorCodec(
  'occurredAt',
  'cursor must be a valid opaque audit log cursor',
);

export const parseListAuditLog = (query: URLSearchParams): ListAuditLogInput => {
  const page = parsePageQuery(query, { defaultLimit: 50, maxLimit: 100 }, [
    'action',
    'actorId',
    'userId',
    'order',
  ]);
  const value = (key: string) => {
    const values = query.getAll(key);
    if (values.length > 1 || values[0] === '')
      throw new BadRequestError(`${key} must be a single non-empty value`);
    return values[0];
  };
  const action = value('action');
  const actorId = value('actorId');
  const userId = value('userId');
  const order = value('order') ?? 'desc';
  if (action !== undefined && !AUDIT_LOG_ACTIONS.some((item) => item === action))
    throw new BadRequestError('unknown audit log action');
  if (actorId !== undefined && actorId !== 'none' && !isUuid(actorId))
    throw new BadRequestError('actorId must be a UUID or none');
  if (userId !== undefined && !isUuid(userId)) throw new BadRequestError('userId must be a UUID');
  if (order !== 'asc' && order !== 'desc') throw new BadRequestError('order must be asc or desc');
  return {
    limit: page.limit,
    cursor: page.cursor === null ? null : auditLogCursor.decode(page.cursor),
    order,
    ...(action !== undefined && { action }),
    ...(actorId !== undefined && { actorId: actorId === 'none' ? null : actorId }),
    ...(userId !== undefined && { userId }),
  };
};
