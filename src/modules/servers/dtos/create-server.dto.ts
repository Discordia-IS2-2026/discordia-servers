import { BadRequestError } from '../../../http/errors.js';
import { SERVER_NAME_MAX_LENGTH } from '../servers.constants.js';

export interface CreateServerDto {
  name: string;
  iconUrl?: string | null;
}

export const parseCreateServer = (body: unknown): CreateServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  const allowed = new Set(['name', 'iconUrl']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (
    typeof data.name !== 'string' ||
    !data.name.trim() ||
    data.name.trim().length > SERVER_NAME_MAX_LENGTH
  ) {
    throw new BadRequestError(
      `name must contain between 1 and ${SERVER_NAME_MAX_LENGTH} characters`,
    );
  }
  if (
    data.iconUrl !== undefined &&
    data.iconUrl !== null &&
    (typeof data.iconUrl !== 'string' || !data.iconUrl.trim())
  ) {
    throw new BadRequestError('iconUrl must be a non-empty string or null');
  }

  const iconUrl = typeof data.iconUrl === 'string' ? data.iconUrl.trim() : null;

  return { name: data.name.trim(), iconUrl: iconUrl ?? null };
};
