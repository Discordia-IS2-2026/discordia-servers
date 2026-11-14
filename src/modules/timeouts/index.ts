import type { PrismaClient } from '../../generated/prisma/client.js';
import { MemberTimeoutsController } from './timeouts.controller.js';
import { TimeoutsRepository } from './timeouts.repository.js';
import { MemberTimeoutsService } from './timeouts.service.js';

export const createMemberTimeoutsController = (db: PrismaClient): MemberTimeoutsController =>
  new MemberTimeoutsController(new MemberTimeoutsService(new TimeoutsRepository(db)));

export {
  MEMBER_TIMEOUT_DURATIONS_SECONDS,
  MEMBER_TIMEOUT_REVOKED_PERMISSIONS,
  activeTimeoutUntil,
  withoutTimedOutPermissions,
} from './member-timeout.js';
export type { MemberTimeoutResponseDto, MyMemberTimeoutResponseDto } from './timeouts.service.js';
