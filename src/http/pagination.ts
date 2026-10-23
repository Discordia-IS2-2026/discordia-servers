import { BadRequestError } from './errors.js';
import { isUuid } from './identity.js';

export interface TimestampCursor {
  timestamp: Date;
  id: string;
}

export interface PageQuery {
  limit: number;
  cursor: string | null;
}

export interface PageLimits {
  defaultLimit: number;
  maxLimit: number;
}

// Cursor opaco en base64url sobre el par (timestamp, id), codificado como {[field]: ISO, id}.
export const createTimestampCursorCodec = (field: string, invalidMessage: string) => {
  const invalidCursor = (): never => {
    throw new BadRequestError(invalidMessage);
  };

  const decode = (value: string): TimestampCursor => {
    try {
      const decoded = Buffer.from(value, 'base64url');
      if (decoded.length === 0 || decoded.toString('base64url') !== value) invalidCursor();

      const parsed: unknown = JSON.parse(decoded.toString('utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) invalidCursor();

      const data = parsed as Record<string, unknown>;
      const timestampValue = data[field];
      const idValue = data.id;
      if (
        Object.keys(data).length !== 2 ||
        typeof timestampValue !== 'string' ||
        !isUuid(idValue)
      ) {
        return invalidCursor();
      }

      const timestamp = new Date(timestampValue);
      if (Number.isNaN(timestamp.getTime()) || timestamp.toISOString() !== timestampValue) {
        invalidCursor();
      }

      return { timestamp, id: idValue };
    } catch (error) {
      if (error instanceof BadRequestError) throw error;
      return invalidCursor();
    }
  };

  const encode = (timestamp: Date, id: string): string =>
    Buffer.from(JSON.stringify({ [field]: timestamp.toISOString(), id })).toString('base64url');

  return { decode, encode };
};

export const parsePageQuery = (
  query: URLSearchParams,
  limits: PageLimits,
  extraKeys: readonly string[] = [],
): PageQuery => {
  const allowedKeys = ['limit', 'cursor', ...extraKeys];
  if ([...query.keys()].some((key) => !allowedKeys.includes(key))) {
    throw new BadRequestError('query contains unknown fields');
  }

  const limitMessage = `limit must be an integer between 1 and ${limits.maxLimit}`;
  const values = query.getAll('limit');
  if (values.length > 1) throw new BadRequestError('limit must be a single integer');
  const rawLimit = values[0];
  if (rawLimit !== undefined && !/^[1-9]\d*$/.test(rawLimit)) {
    throw new BadRequestError(limitMessage);
  }
  const limit = rawLimit === undefined ? limits.defaultLimit : Number(rawLimit);
  if (limit > limits.maxLimit) throw new BadRequestError(limitMessage);

  const cursors = query.getAll('cursor');
  if (cursors.length > 1) throw new BadRequestError('cursor must be a single value');

  return { limit, cursor: cursors[0] ?? null };
};
