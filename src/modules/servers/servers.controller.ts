import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { CreateServerDto } from './dtos/create-server.dto.js';
import { SERVER_NAME_MAX_LENGTH } from './servers.constants.js';
import type { ServersService } from './servers.service.js';

const parseCreateServer = (body: unknown): CreateServerDto => {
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

export class ServersController {
  constructor(private readonly service: ServersService) {}

  async create(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['POST']);
    }

    const userId = getUserId(req.headers);
    const input = parseCreateServer(await readJson(req));
    sendJson(res, 201, await this.service.create(userId, input));
  }
}
