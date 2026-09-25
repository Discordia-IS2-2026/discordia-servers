import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface UpdateChannelInput {
  name?: string;
  topic?: string | null;
  categoryId?: string | null;
}

export const parseUpdateChannel = (body: unknown): UpdateChannelInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  const keys = Object.keys(data);
  if (!keys.length || keys.some((key) => !['name', 'topic', 'categoryId'].includes(key))) {
    throw new BadRequestError('body must contain name, topic or categoryId and no unknown fields');
  }
  const input: UpdateChannelInput = {};
  if ('categoryId' in data) {
    if (data.categoryId !== null && !isUuid(data.categoryId)) {
      throw new BadRequestError('categoryId must be a UUID or null');
    }
    input.categoryId = data.categoryId as string | null;
  }
  if ('name' in data) {
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
      throw new BadRequestError('name must contain between 1 and 100 characters');
    }
    input.name = data.name.trim();
  }
  if ('topic' in data) {
    if (data.topic !== null && (typeof data.topic !== 'string' || data.topic.length > 1024)) {
      throw new BadRequestError('topic must be a string of at most 1024 characters or null');
    }
    input.topic = data.topic as string | null;
  }
  return input;
};
