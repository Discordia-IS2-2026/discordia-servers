import type { PrismaClient } from '../../generated/prisma/client.js';
import type { StaffAuthenticator } from '../../http/staff-auth.js';
import { StaffController } from './staff.controller.js';
import { StaffRepository } from './staff.repository.js';
import { StaffService } from './staff.service.js';
import { MetricsService } from '../metrics/metrics.service.js';

export const createStaffController = (
  db: PrismaClient,
  authenticate: StaffAuthenticator,
): StaffController =>
  new StaffController(
    new StaffService(new StaffRepository(db)),
    authenticate,
    new MetricsService(db),
  );

export type {
  ListStaffServersResponseDto,
  StaffServerResponseDto,
} from './dtos/list-staff-servers.dto.js';
export type {
  ListStaffServerSuspensionsResponseDto,
  StaffServerSuspensionResponseDto,
} from './dtos/staff-server-suspension.dto.js';
