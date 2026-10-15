import { BadRequestError } from '../../../http/errors.js';

export interface UpdateCategoryInput {
  position: number;
}

export const parseUpdateCategory = (body: unknown): UpdateCategoryInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (
    Object.keys(data).length !== 1 ||
    typeof data.position !== 'number' ||
    !Number.isInteger(data.position) ||
    data.position < 0 ||
    data.position > 2147483647
  ) {
    throw new BadRequestError(
      'body must contain only position, an integer between 0 and 2147483647',
    );
  }
  return { position: data.position };
};
