import type { PrismaClient } from '../../generated/prisma/client.js';
import { StaffController } from './staff.controller.js';
import { StaffRepository } from './staff.repository.js';
import { StaffService } from './staff.service.js';

export const createStaffController = (db: PrismaClient): StaffController =>
  new StaffController(new StaffService(new StaffRepository(db)));

export type {
  ListStaffServersResponseDto,
  StaffServerResponseDto,
} from './dtos/list-staff-servers.dto.js';
