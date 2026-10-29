export type { Server } from '../../generated/prisma/client.js';

import { config } from '../../config/index.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { loggerFor } from '../../logging/logger.js';
import { ServersController } from './servers.controller.js';
import { ServersRepository } from './servers.repository.js';
import { ServersService } from './servers.service.js';

export const createServersController = (
  db: PrismaClient,
  mediaPublicBaseUrl = config.media.publicBaseUrl,
): ServersController =>
  new ServersController(
    new ServersService(new ServersRepository(db), loggerFor('servers')),
    mediaPublicBaseUrl,
  );
