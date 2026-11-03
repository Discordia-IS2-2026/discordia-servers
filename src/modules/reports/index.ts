export type { ServerReport } from '../../generated/prisma/client.js';

import type { PrismaClient } from '../../generated/prisma/client.js';
import { config } from '../../config/index.js';
import { NotFoundError } from '../../http/errors.js';
import { ChannelsRepository } from '../channels/channels.repository.js';
import { ChannelsService } from '../channels/channels.service.js';
import { HttpMessageLookup, type MessageLookup } from './message-lookup.js';
import type { ReportPermissionChecker } from './report-permission-checker.js';
import { ReportsController } from './reports.controller.js';
import { ReportsRepository } from './reports.repository.js';
import { ReportsService, type ChannelAccessCheck } from './reports.service.js';
import { RoleReportPermissionChecker } from './role-report-permission-checker.js';

export interface ReportsDependencies {
  permissionChecker?: ReportPermissionChecker;
  messageLookup?: MessageLookup;
}

const channelAccessCheck = (db: PrismaClient): ChannelAccessCheck => {
  const channels = new ChannelsService(new ChannelsRepository(db));
  return async (channelId, userId) => {
    try {
      const { allowed, serverId } = await channels.checkMembership({ channelId, userId });
      return { allowed, serverId };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };
};

export const createReportsController = (
  db: PrismaClient,
  dependencies: ReportsDependencies = {},
): ReportsController =>
  new ReportsController(
    new ReportsService(
      new ReportsRepository(db),
      dependencies.permissionChecker ?? new RoleReportPermissionChecker(),
      dependencies.messageLookup ?? new HttpMessageLookup(config.messagingServiceUrl),
      channelAccessCheck(db),
    ),
  );

export type {
  ReportAuthorityReader,
  ReportPermissionChecker,
  ReportReviewerReader,
  ReportServerContext,
} from './report-permission-checker.js';
export type { MessageLookup, ReportedMessage } from './message-lookup.js';
export { REPORT_REVIEW_PERMISSIONS } from './role-report-permission-checker.js';
export {
  REPORT_ALREADY_CLOSED,
  REPORT_ALREADY_PENDING,
  REPORT_ALREADY_PENDING_DETAIL,
} from './reports.service.js';
export type { ReportResponseDto } from './dtos/report-response.dto.js';
export type { ListReportsResponseDto } from './dtos/list-reports.dto.js';
