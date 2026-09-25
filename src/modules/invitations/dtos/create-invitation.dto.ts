import { BadRequestError } from '../../../http/errors.js';

const POSTGRES_INTEGER_MAX = 2_147_483_647;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export interface CreateInvitationDto {
  expiresAt: Date | null;
  maxUses: number | null;
}

export const parseCreateInvitation = (body: unknown): CreateInvitationDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  const allowed = new Set(['expiresAt', 'maxUses']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }

  let expiresAt: Date | null = null;
  if (data.expiresAt !== undefined && data.expiresAt !== null) {
    if (typeof data.expiresAt !== 'string' || !ISO_DATE_TIME.test(data.expiresAt)) {
      throw new BadRequestError('expiresAt must be an ISO 8601 date-time or null');
    }
    expiresAt = new Date(data.expiresAt);
    if (Number.isNaN(expiresAt.getTime())) {
      throw new BadRequestError('expiresAt must be a valid ISO 8601 date-time');
    }
  }

  if (
    data.maxUses !== undefined &&
    data.maxUses !== null &&
    (typeof data.maxUses !== 'number' ||
      !Number.isInteger(data.maxUses) ||
      data.maxUses <= 0 ||
      data.maxUses > POSTGRES_INTEGER_MAX)
  ) {
    throw new BadRequestError(
      `maxUses must be an integer between 1 and ${POSTGRES_INTEGER_MAX} or null`,
    );
  }

  return {
    expiresAt,
    maxUses: data.maxUses === undefined || data.maxUses === null ? null : data.maxUses,
  };
};
