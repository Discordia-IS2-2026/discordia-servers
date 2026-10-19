import type { PrismaClient } from '../../generated/prisma/client.js';
import { RolesController } from './roles.controller.js';
import { RolesRepository } from './roles.repository.js';
import { RolesService } from './roles.service.js';

export { unionRolePermissions } from './role-permissions.js';
export { effectivePermissions } from './effective-permissions.js';
export { effectiveChannelPermissions } from './effective-channel-permissions.js';

export const createRolesController = (db: PrismaClient): RolesController =>
  new RolesController(new RolesService(new RolesRepository(db)));
