import { BadRequestError } from '../../../http/errors.js';
import {
  MAX_MEMBER_TIMEOUT_REASON_LENGTH,
  MEMBER_TIMEOUT_DURATIONS_SECONDS,
  isMemberTimeoutDuration,
} from '../member-timeout.js';

export interface SetMemberTimeoutDto {
  durationSeconds: number;
  reason: string | null;
}

export const parseSetMemberTimeout = (body: unknown): SetMemberTimeoutDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  const allowed = new Set(['durationSeconds', 'reason']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }

  if (!isMemberTimeoutDuration(data.durationSeconds)) {
    throw new BadRequestError(
      `durationSeconds must be one of ${MEMBER_TIMEOUT_DURATIONS_SECONDS.join(', ')}`,
    );
  }

  if (data.reason === undefined || data.reason === null) {
    return { durationSeconds: data.durationSeconds, reason: null };
  }
  if (typeof data.reason !== 'string') {
    throw new BadRequestError('reason must be a string or null');
  }
  const reason = data.reason.trim();
  if (reason.length > MAX_MEMBER_TIMEOUT_REASON_LENGTH) {
    throw new BadRequestError(
      `reason must be at most ${MAX_MEMBER_TIMEOUT_REASON_LENGTH} characters`,
    );
  }
  return { durationSeconds: data.durationSeconds, reason: reason === '' ? null : reason };
};
