import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface CreateChannelInput {
  name: string;
  type: 'TEXT' | 'VOICE';
  categoryId: string | null;
  position?: number;
}

export const parseCreateChannel = (body: unknown): CreateChannelInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  const allowed = new Set(['name', 'type', 'categoryId', 'position']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
    throw new BadRequestError('name must contain between 1 and 100 characters');
  }
  if (data.type !== 'TEXT' && data.type !== 'VOICE') {
    throw new BadRequestError('type must be TEXT or VOICE');
  }
  if (
    data.position !== undefined &&
    (typeof data.position !== 'number' ||
      !Number.isInteger(data.position) ||
      data.position < 0 ||
      data.position > 2147483647)
  ) {
    throw new BadRequestError('position must be an integer between 0 and 2147483647');
  }
  if (data.categoryId !== undefined && data.categoryId !== null && !isUuid(data.categoryId)) {
    throw new BadRequestError('categoryId must be a UUID or null');
  }
  return {
    name: data.name.trim(),
    type: data.type,
    position: data.position,
    categoryId: data.categoryId ?? null,
  };
};
