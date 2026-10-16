import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import { createTimestampCursorCodec, parsePageQuery } from '../../../http/pagination.js';
import type { BanResponseDto } from './ban-response.dto.js';

export const DEFAULT_BANS_LIMIT = 50;
export const MAX_BANS_LIMIT = 100;

export interface BanCursor {
  createdAt: Date;
  id: string;
}

export interface ListBansInput {
  limit: number;
  cursor: BanCursor | null;
}

export interface ListBansResponseDto {
  data: BanResponseDto[];
  nextCursor: string | null;
}

const banCursor = createTimestampCursorCodec(
  'createdAt',
  'cursor must be a valid opaque ban cursor',
);

export const encodeBanCursor = (row: { id: string; createdAt: Date }): string =>
  banCursor.encode(row.createdAt, row.id);

export const parseListBans = (
  serverId: string | undefined,
  query: URLSearchParams,
): { serverId: string; input: ListBansInput } => {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  const page = parsePageQuery(query, {
    defaultLimit: DEFAULT_BANS_LIMIT,
    maxLimit: MAX_BANS_LIMIT,
  });
  const cursor = page.cursor === null ? null : banCursor.decode(page.cursor);

  return {
    serverId,
    input: {
      limit: page.limit,
      cursor: cursor && { createdAt: cursor.timestamp, id: cursor.id },
    },
  };
};
