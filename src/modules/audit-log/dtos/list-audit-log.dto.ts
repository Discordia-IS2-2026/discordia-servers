import { createTimestampCursorCodec, parsePageQuery } from '../../../http/pagination.js';

export const auditLogCursor = createTimestampCursorCodec(
  'occurredAt',
  'cursor must be a valid opaque audit log cursor',
);

export const parseListAuditLog = (query: URLSearchParams) => {
  const page = parsePageQuery(query, { defaultLimit: 50, maxLimit: 100 });
  return {
    limit: page.limit,
    cursor: page.cursor === null ? null : auditLogCursor.decode(page.cursor),
  };
};

export type ListAuditLogInput = ReturnType<typeof parseListAuditLog>;
