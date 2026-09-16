import http from 'node:http';

import { serveDocs } from './docs/routes.js';
import { prisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { createChannelsController } from './modules/channels/index.js';
import { handleServerRoutes } from './modules/servers/server.routes.js';

const logger = loggerFor('http');

export const createApp = (db = prisma): http.Server => {
  const channelsController = createChannelsController(db);

  return http.createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    if (await serveDocs(req, res, pathname)) return;
    if (await handleServerRoutes(req, res, pathname, db)) return;

    const channelRoute = /^\/servers\/([^/]+)\/channels\/?$/.exec(pathname);
    if (channelRoute) {
      await channelsController.create(req, res, channelRoute[1]);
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
};
