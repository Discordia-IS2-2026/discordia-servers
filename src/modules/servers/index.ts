export type { Server } from '../../generated/prisma/client.js';

import type { PrismaClient } from '../../generated/prisma/client.js';
import { ServersController } from './servers.controller.js';
import { ServersRepository } from './servers.repository.js';
import { ServersService } from './servers.service.js';

export const createServersController = (db: PrismaClient): ServersController =>
  new ServersController(new ServersService(new ServersRepository(db)));
