import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../http/errors.js';
import { getUserId } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { loggerFor } from '../../logging/logger.js';
import type { CreateServerDto } from './dto/create-server.dto.js';
import { createServer } from './server.service.js';

const logger = loggerFor('servers-http');

const parseCreateServer = (body: unknown): CreateServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'name')) {
    throw new HttpError(400, 'body contains unknown fields');
  }
  if (typeof data.name !== 'string' || !data.name.trim()) {
    throw new HttpError(400, 'name must be a non-empty string');
  }

  return { name: data.name.trim() };
};

export const handleServerRoutes = async (
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  db: PrismaClient,
): Promise<boolean> => {
  if (!/^\/servers\/?$/.test(pathname)) return false;

  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    sendJson(res, 405, { error: 'method not allowed' });
    return true;
  }

  try {
    const userId = getUserId(req.headers);
    const input = parseCreateServer(await readJson(req));
    sendJson(res, 201, await createServer(db, userId, input));
  } catch (error) {
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
    } else {
      logger.error({ error }, 'server creation failed');
      sendJson(res, 500, { error: 'internal server error' });
    }
  }

  return true;
};
