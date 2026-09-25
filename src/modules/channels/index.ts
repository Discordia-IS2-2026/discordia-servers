export type { Channel } from '../../generated/prisma/client.js';
export { ChannelType } from '../../generated/prisma/enums.js';

import type { PrismaClient } from '../../generated/prisma/client.js';
import { ChannelsController } from './channels.controller.js';
import { ChannelsRepository } from './channels.repository.js';
import { ChannelsService } from './channels.service.js';

export const createChannelsController = (db: PrismaClient): ChannelsController =>
  new ChannelsController(new ChannelsService(new ChannelsRepository(db)));
