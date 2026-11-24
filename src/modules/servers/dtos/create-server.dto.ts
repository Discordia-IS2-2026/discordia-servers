import { BadRequestError } from '../../../http/errors.js';
import {
  DEFAULT_SERVER_TEMPLATE,
  SERVER_TEMPLATE_IDS,
  isServerTemplateId,
  type ServerTemplateId,
} from '../servers.templates.js';
import { parseServerImageUrl, parseServerName } from './server-fields.js';

export interface CreateServerDto {
  name: string;
  iconUrl?: string | null;
  /** Estructura inicial de canales. Si no viene, `custom` (los dos canales de siempre). */
  template?: ServerTemplateId;
}

export const parseCreateServer = (body: unknown, mediaPublicBaseUrl: string): CreateServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  const allowed = new Set(['name', 'iconUrl', 'template']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  const name = parseServerName(data.name);
  const iconUrl =
    data.iconUrl === undefined
      ? null
      : parseServerImageUrl(data.iconUrl, 'iconUrl', mediaPublicBaseUrl);

  if (data.template !== undefined && !isServerTemplateId(data.template)) {
    throw new BadRequestError(`template must be one of: ${SERVER_TEMPLATE_IDS.join(', ')}`);
  }
  const template = data.template ?? DEFAULT_SERVER_TEMPLATE;

  return { name, iconUrl, template };
};
