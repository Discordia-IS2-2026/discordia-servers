import { BadRequestError } from '../../../http/errors.js';
import { parseServerImageUrl, parseServerName } from './server-fields.js';

export interface CreateServerDto {
  name: string;
  iconUrl?: string | null;
}

export const parseCreateServer = (body: unknown, mediaPublicBaseUrl: string): CreateServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  const allowed = new Set(['name', 'iconUrl']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  const name = parseServerName(data.name);
  const iconUrl =
    data.iconUrl === undefined
      ? null
      : parseServerImageUrl(data.iconUrl, 'iconUrl', mediaPublicBaseUrl);

  return { name, iconUrl };
};
