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

/**
 * Identidad **opcional** para endpoints internos que degradan sin actor (p. ej.
 * la resolución de menciones: sin identidad no se expanden roles). Un header
 * ausente o malformado se trata como "sin identidad", nunca como 401.
 */
export const getOptionalUserId = (headers: IncomingHttpHeaders): string | undefined => {
  const userId = headers['x-user-id'];
  return isUuid(userId) ? userId : undefined;
};

export const getPlatformRole = (headers: IncomingHttpHeaders): string | null => {
  const role = headers['x-user-role'];
  return typeof role === 'string' ? role : null;
};

export const requireStaff = (headers: IncomingHttpHeaders): void => {
  if (getPlatformRole(headers) !== 'staff') throw new ForbiddenError('staff role required');
};
