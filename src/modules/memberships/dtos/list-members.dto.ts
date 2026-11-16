import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import { createTimestampCursorCodec, parsePageQuery } from '../../../http/pagination.js';

export const DEFAULT_MEMBERS_LIMIT = 50;
export const MAX_MEMBERS_LIMIT = 100;

export interface MembershipCursor {
  joinedAt: Date;
  id: string;
}

export interface ListMembersInput {
  limit: number;
  cursor: MembershipCursor | null;
}

export interface MemberResponseDto {
  membershipId: string;
  userId: string;
  joinedAt: string;
  /**
   * Fin del aislamiento temporal vigente (ISO 8601, UTC), o null si no está
   * aislado o ya venció. Solo lo completa la lista de miembros del servidor.
   */
  timedOutUntil?: string | null;
}

export interface ListMembersResponseDto {
  data: MemberResponseDto[];
  nextCursor: string | null;
}

type MembershipRow = {
  id: string;
  userId: string;
  joinedAt: Date;
};

const membershipCursor = createTimestampCursorCodec(
  'joinedAt',
  'cursor must be a valid opaque membership cursor',
);

export const encodeMembershipCursor = (row: Pick<MembershipRow, 'id' | 'joinedAt'>): string =>
  membershipCursor.encode(row.joinedAt, row.id);

export const parseListMembers = (
  serverId: string | undefined,
  query: URLSearchParams,
): { serverId: string; input: ListMembersInput } => {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  const page = parsePageQuery(query, {
    defaultLimit: DEFAULT_MEMBERS_LIMIT,
    maxLimit: MAX_MEMBERS_LIMIT,
  });
  const cursor = page.cursor === null ? null : membershipCursor.decode(page.cursor);

  return {
    serverId,
    input: {
      limit: page.limit,
      cursor: cursor && { joinedAt: cursor.timestamp, id: cursor.id },
    },
  };
};

export const toMemberResponse = (row: MembershipRow): MemberResponseDto => ({
  membershipId: row.id,
  userId: row.userId,
  joinedAt: row.joinedAt.toISOString(),
});
