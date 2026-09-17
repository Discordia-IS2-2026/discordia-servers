import http from 'node:http';

import { serveDocs } from './docs/routes.js';
import { prisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { createChannelsController } from './modules/channels/index.js';
import {
  createInvitationsController,
  type InvitationsDependencies,
} from './modules/invitations/index.js';
import { createServersController } from './modules/servers/index.js';

const logger = loggerFor('http');

export const createApp = (
  db = prisma,
  invitationDependencies: InvitationsDependencies = {},
): http.Server => {
  const channelsController = createChannelsController(db);
  const invitationsController = createInvitationsController(db, invitationDependencies);
  const serversController = createServersController(db);

  return http.createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?')[0] ?? '/';
    if (await serveDocs(req, res, pathname)) return;

    if (/^\/servers\/?$/.test(pathname)) {
      await serversController.create(req, res);
      return;
    }

    const channelRoute = /^\/servers\/([^/]+)\/channels\/?$/.exec(pathname);
    if (channelRoute) {
      await channelsController.create(req, res, channelRoute[1]);
      return;
    }

    const invitationRoute = /^\/servers\/([^/]+)\/invites\/?$/.exec(pathname);
    if (invitationRoute) {
      await invitationsController.create(req, res, invitationRoute[1]);
      return;
    }

    const invitationRevocationRoute = /^\/servers\/([^/]+)\/invites\/([^/]+)\/?$/.exec(pathname);
    if (invitationRevocationRoute) {
      await invitationsController.revoke(
        req,
        res,
        invitationRevocationRoute[1],
        invitationRevocationRoute[2],
      );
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
