import type { IncomingHttpHeaders } from 'node:http';
import { ForbiddenError, UnauthorizedError } from './errors.js';

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// Temporary identity contract; replace with a verified gateway identity later.
export const getUserId = (headers: IncomingHttpHeaders): string => {
  const userId = headers['x-user-id'];
  if (!isUuid(userId)) throw new UnauthorizedError('a valid x-user-id is required');
  return userId;
};

export const getPlatformRole = (headers: IncomingHttpHeaders): string | null => {
  const role = headers['x-user-role'];
  return typeof role === 'string' ? role : null;
};

export const requireStaff = (headers: IncomingHttpHeaders): void => {
  if (getPlatformRole(headers) !== 'staff') throw new ForbiddenError('staff role required');
};
