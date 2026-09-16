import http from 'node:http';

import { serveDocs } from './docs/routes.js';
import { HttpError } from './http/errors.js';
import { getUserId, isUuid } from './http/identity.js';
import { readJson, sendJson } from './http/json.js';
import { prisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { createChannel, parseCreateChannel } from './modules/channels/create-channel.js';
import { handleServerRoutes } from './modules/servers/server.routes.js';

const logger = loggerFor('http');

export const createApp = (db = prisma): http.Server =>
  http.createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    if (await serveDocs(req, res, pathname)) return;
    if (await handleServerRoutes(req, res, pathname, db)) return;

    const channelRoute = /^\/servers\/([^/]+)\/channels\/?$/.exec(pathname);
    if (channelRoute) {
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST');
        sendJson(res, 405, { error: 'method not allowed' });
        return;
      }
      try {
        const serverId = channelRoute[1];
        if (!isUuid(serverId)) throw new HttpError(400, 'serverId must be a UUID');
        const userId = getUserId(req.headers);
        const input = parseCreateChannel(await readJson(req));
        const channel = await createChannel(db, serverId, userId, input);
        sendJson(res, 201, channel);
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message });
        } else if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'P2003'
        ) {
          sendJson(res, 409, { error: 'server or category changed; retry the request' });
        } else {
          logger.error({ error }, 'channel creation failed');
          sendJson(res, 500, { error: 'internal server error' });
        }
      }
      return;
    }

    if (req.method === 'GET' && req.url === '/livez') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    if (req.method === 'GET' && req.url === '/readyz') {
      try {
        await db.$queryRaw`SELECT 1`;

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ready' }));
      } catch (error) {
        logger.error({ error }, 'readiness check failed');

        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'not ready' }));
      }

      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
