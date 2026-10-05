import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export const MAX_BAN_REASON_LENGTH = 512;

export interface CreateBanDto {
  userId: string;
  reason: string | null;
}

export const parseCreateBan = (body: unknown): CreateBanDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  const allowed = new Set(['userId', 'reason']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }

  if (!isUuid(data.userId)) throw new BadRequestError('userId must be a UUID');

  if (data.reason === undefined || data.reason === null) {
    return { userId: data.userId, reason: null };
  }
  if (typeof data.reason !== 'string') {
    throw new BadRequestError('reason must be a string or null');
  }
  const reason = data.reason.trim();
  if (reason.length > MAX_BAN_REASON_LENGTH) {
    throw new BadRequestError(`reason must be at most ${MAX_BAN_REASON_LENGTH} characters`);
  }

  return { userId: data.userId, reason: reason === '' ? null : reason };
};
