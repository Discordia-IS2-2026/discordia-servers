import { BadRequestError } from '../../../http/errors.js';
import { isEmojiObjectKey } from '../custom-emojis.js';

export interface CreateEmojiInput {
  /** Se valida en el servicio, después del permiso, para poder limpiar el archivo. */
  name: unknown;
  objectKey: string;
}

/**
 * `POST /servers/{serverId}/emojis`: `{ "name": string, "objectKey": string }`.
 * El archivo ya se subió con un presign de media (purpose `emoji`). Acá solo se
 * mira la forma; nombre, archivo real y capacidad los valida el servicio.
 */
export const parseCreateEmoji = (body: unknown): CreateEmojiInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'name' && key !== 'objectKey')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (!isEmojiObjectKey(data.objectKey)) {
    throw new BadRequestError('objectKey must be a key returned by media for the "emoji" purpose');
  }
  return { name: data.name, objectKey: data.objectKey };
};

/** `?ids=a,b,c`: hasta 100 UUIDs distintos. */
export const parseEmojiIds = (raw: string | null, isUuid: (v: unknown) => boolean): string[] => {
  const ids = [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) throw new BadRequestError('ids is required');
  if (ids.length > 100) throw new BadRequestError('at most 100 ids per request');
  if (!ids.every(isUuid)) throw new BadRequestError('ids must be UUIDs');
  return ids;
};
