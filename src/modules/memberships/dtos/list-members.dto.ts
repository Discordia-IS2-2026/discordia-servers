import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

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

const invalidCursor = (): never => {
  throw new BadRequestError('cursor must be a valid opaque membership cursor');
};

const decodeCursor = (value: string): MembershipCursor => {
  try {
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.length === 0 || decoded.toString('base64url') !== value) invalidCursor();

    const parsed: unknown = JSON.parse(decoded.toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) invalidCursor();

    const data = parsed as Record<string, unknown>;
    const joinedAtValue = data.joinedAt;
    const idValue = data.id;
    if (Object.keys(data).length !== 2 || typeof joinedAtValue !== 'string' || !isUuid(idValue)) {
      throw new BadRequestError('cursor must be a valid opaque membership cursor');
    }

    const joinedAt = new Date(joinedAtValue);
    if (Number.isNaN(joinedAt.getTime()) || joinedAt.toISOString() !== joinedAtValue) {
      invalidCursor();
    }

    return { joinedAt, id: idValue };
  } catch (error) {
    if (error instanceof BadRequestError) throw error;
    return invalidCursor();
  }
};

export const encodeMembershipCursor = (row: Pick<MembershipRow, 'id' | 'joinedAt'>): string =>
  Buffer.from(JSON.stringify({ joinedAt: row.joinedAt.toISOString(), id: row.id })).toString(
    'base64url',
  );

export const parseListMembers = (
  serverId: string | undefined,
  query: URLSearchParams,
): { serverId: string; input: ListMembersInput } => {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  if ([...query.keys()].some((key) => key !== 'limit' && key !== 'cursor')) {
    throw new BadRequestError('query contains unknown fields');
  }

  const limits = query.getAll('limit');
  if (limits.length > 1) throw new BadRequestError('limit must be a single integer');
  const rawLimit = limits[0];
  if (rawLimit !== undefined && !/^[1-9]\d*$/.test(rawLimit)) {
    throw new BadRequestError('limit must be an integer between 1 and 100');
  }
  const limit = rawLimit === undefined ? DEFAULT_MEMBERS_LIMIT : Number(rawLimit);
  if (limit > MAX_MEMBERS_LIMIT) {
    throw new BadRequestError('limit must be an integer between 1 and 100');
  }

  const cursors = query.getAll('cursor');
  if (cursors.length > 1) throw new BadRequestError('cursor must be a single value');

  return {
    serverId,
    input: { limit, cursor: cursors[0] === undefined ? null : decodeCursor(cursors[0]) },
  };
};

export const toMemberResponse = (row: MembershipRow): MemberResponseDto => ({
  membershipId: row.id,
  userId: row.userId,
  joinedAt: row.joinedAt.toISOString(),
});
