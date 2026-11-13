import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export const MAX_REPORT_REASON_LENGTH = 512;

export type CreateReportDto =
  | { targetType: 'MESSAGE'; messageId: string; reason: string }
  | { targetType: 'USER'; userId: string; reason: string };

const parseReason = (value: unknown): string => {
  if (typeof value !== 'string') throw new BadRequestError('reason must be a string');
  const reason = value.trim();
  if (reason === '') throw new BadRequestError('reason is required');
  if (reason.length > MAX_REPORT_REASON_LENGTH) {
    throw new BadRequestError(`reason must be at most ${MAX_REPORT_REASON_LENGTH} characters`);
  }
  return reason;
};

export const parseCreateReport = (body: unknown): CreateReportDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  if (data.targetType !== 'MESSAGE' && data.targetType !== 'USER') {
    throw new BadRequestError('targetType must be MESSAGE or USER');
  }
  const targetKey = data.targetType === 'MESSAGE' ? 'messageId' : 'userId';
  const allowed = new Set(['targetType', targetKey, 'reason']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (!isUuid(data[targetKey])) throw new BadRequestError(`${targetKey} must be a UUID`);

  const reason = parseReason(data.reason);
  return data.targetType === 'MESSAGE'
    ? { targetType: 'MESSAGE', messageId: data.messageId as string, reason }
    : { targetType: 'USER', userId: data.userId as string, reason };
};
