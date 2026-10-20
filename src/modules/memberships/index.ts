import type { PrismaClient } from '../../generated/prisma/client.js';
import { MembershipsController } from './memberships.controller.js';
import { MembershipsRepository } from './memberships.repository.js';
import { MembershipsService } from './memberships.service.js';

export const createMembershipsController = (db: PrismaClient): MembershipsController =>
  new MembershipsController(new MembershipsService(new MembershipsRepository(db)));

export type { LeaveServerResponseDto } from './dtos/leave-server-response.dto.js';
export type { ListMembersResponseDto, MemberResponseDto } from './dtos/list-members.dto.js';
export type { ResolveMentionsResponseDto } from './dtos/resolve-mentions.dto.js';
