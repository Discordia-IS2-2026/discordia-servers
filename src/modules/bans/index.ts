export type { ServerBan } from '../../generated/prisma/client.js';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type { BanPermissionChecker } from './ban-permission-checker.js';
import { BansController } from './bans.controller.js';
import { BansRepository } from './bans.repository.js';
import { BansService } from './bans.service.js';
import { RoleBanPermissionChecker } from './role-ban-permission-checker.js';

export interface BansDependencies {
  permissionChecker?: BanPermissionChecker;
}

export const createBansController = (
  db: PrismaClient,
  dependencies: BansDependencies = {},
): BansController =>
  new BansController(
    new BansService(
      new BansRepository(db),
      dependencies.permissionChecker ?? new RoleBanPermissionChecker(),
    ),
  );

export type {
  BanAuthorityReader,
  BanDecision,
  BanPermissionChecker,
  BanServerContext,
} from './ban-permission-checker.js';
export { BAN_TARGET_ROLE_TOO_HIGH_DETAIL } from './bans.service.js';
export type { BanResponseDto } from './dtos/ban-response.dto.js';
export type { ListBansResponseDto } from './dtos/list-bans.dto.js';
