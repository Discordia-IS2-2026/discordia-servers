import { BadRequestError } from '../../../http/errors.js';

export interface CreateCategoryInput {
  name: string;
}

export const parseCreateCategory = (body: unknown): CreateCategoryInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'name')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
    throw new BadRequestError('name must contain between 1 and 100 characters');
  }
  return { name: data.name.trim() };
};
