import { BadRequestError } from '../../../http/errors.js';

export interface UpdateThreadInput {
  name?: string;
  archived?: boolean;
}

export const parseUpdateThread = (body: unknown): UpdateThreadInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  const keys = Object.keys(data);
  if (!keys.length || keys.some((key) => !['name', 'archived'].includes(key))) {
    throw new BadRequestError('body must contain name or archived and no unknown fields');
  }
  const input: UpdateThreadInput = {};
  if ('name' in data) {
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
      throw new BadRequestError('name must contain between 1 and 100 characters');
    }
    input.name = data.name.trim();
  }
  if ('archived' in data) {
    if (typeof data.archived !== 'boolean') {
      throw new BadRequestError('archived must be a boolean');
    }
    input.archived = data.archived;
  }
  return input;
};
