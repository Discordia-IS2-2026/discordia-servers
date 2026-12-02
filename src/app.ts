import http from 'node:http';

import { serveDocs } from './docs/routes.js';
import { MethodNotAllowedError, NotFoundError, UnauthorizedError } from './http/errors.js';
import { sendJson } from './http/json.js';
import { requestPathname } from './http/problem-details.js';
import { createStaffAuthenticator, type SessionRevocationCheck } from './http/staff-auth.js';
import { withHttpHandling } from './http/request-handler.js';
import { prisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { createBansController, type BansDependencies } from './modules/bans/index.js';
import { createAuditLogController } from './modules/audit-log/index.js';
import { createChannelsController } from './modules/channels/index.js';
import { createCategoriesController } from './modules/categories/index.js';
import {
  createInvitationsController,
  type InvitationsDependencies,
} from './modules/invitations/index.js';
import { createServersController } from './modules/servers/index.js';
import { createOwnershipController } from './modules/ownership/index.js';
import { createStaffController } from './modules/staff/index.js';
import { createMembershipsController } from './modules/memberships/index.js';
import { MetricsController } from './modules/metrics/metrics.controller.js';
import { MetricsService } from './modules/metrics/metrics.service.js';
import { MemberGrowthController } from './modules/metrics/member-growth.controller.js';
import { MemberGrowthService } from './modules/metrics/member-growth.service.js';
import { PlatformMetricsController } from './modules/metrics/platform-metrics.controller.js';
import { PlatformMetricsService } from './modules/metrics/platform-metrics.service.js';
import { createReportsController, type ReportsDependencies } from './modules/reports/index.js';
import { createRolesController } from './modules/roles/index.js';
import { createWordFilterController } from './modules/word-filter/index.js';
import { createEmojisController, type EmojisDependencies } from './modules/emojis/index.js';
import { createMemberTimeoutsController } from './modules/timeouts/index.js';
import { createBoostsController, type BoostsDependencies } from './modules/boosts/index.js';
import { config } from './config/index.js';
import { issueSubscription, type RevocationCheck } from './realtime/protocol.js';

const logger = loggerFor('http');

export const createApp = (
  db = prisma,
  invitationDependencies: InvitationsDependencies = {},
  banDependencies: BansDependencies = {},
  realtimeDependencies: { secret?: string; isRevoked?: RevocationCheck } = {},
  staffDependencies: { secret?: string; isSessionRevoked?: SessionRevocationCheck } = {},
  reportDependencies: ReportsDependencies = {},
  emojiDependencies: EmojisDependencies = {},
  boostDependencies: BoostsDependencies = {},
): http.Server => {
  const channelsController = createChannelsController(db);
  const categoriesController = createCategoriesController(db);
  const invitationsController = createInvitationsController(db, invitationDependencies);
  const serversController = createServersController(db);
  const ownershipController = createOwnershipController(db);
  const membershipsController = createMembershipsController(db);
  const memberTimeoutsController = createMemberTimeoutsController(db);
  const metricsController = new MetricsController(new MetricsService(db));
  const memberGrowthController = new MemberGrowthController(new MemberGrowthService(db));
  const platformMetricsController = new PlatformMetricsController(
    new PlatformMetricsService(db),
    createStaffAuthenticator(
      staffDependencies.secret ?? config.jwtSecret,
      staffDependencies.isSessionRevoked ?? (async () => false),
    ),
  );
  const rolesController = createRolesController(db);
  const bansController = createBansController(db, banDependencies);
  const auditLogController = createAuditLogController(
    db,
    staffDependencies.secret ?? config.jwtSecret,
    staffDependencies.isSessionRevoked ?? (async () => false),
  );
  const reportsController = createReportsController(db, reportDependencies);
  const wordFilterController = createWordFilterController(db);
  const emojisController = createEmojisController(db, emojiDependencies);
  const boostsController = createBoostsController(db, boostDependencies);
  const staffController = createStaffController(
    db,
    createStaffAuthenticator(
      staffDependencies.secret ?? config.jwtSecret,
      staffDependencies.isSessionRevoked ?? (async () => false),
    ),
  );

  return http.createServer(
    withHttpHandling(async (req, res) => {
      const pathname = requestPathname(req);
      if (await serveDocs(req, res, pathname)) return;

      // Token entre servicios: si INTERNAL_SERVICE_TOKEN está definido,
      // las rutas /internal/* exigen el header x-internal-token. Si no se define,
      // el comportamiento es el de siempre (red interna, docker-compose).
      const internalToken = process.env.INTERNAL_SERVICE_TOKEN;
      if (
        internalToken &&
        pathname.startsWith('/internal/') &&
        req.headers['x-internal-token'] !== internalToken
      ) {
        throw new UnauthorizedError('a valid x-internal-token is required');
      }

      const realtimeRoute = /^\/servers\/([^/]+)\/realtime\/?$/.exec(pathname);
      if (realtimeRoute) {
        if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
        const authorization = req.headers.authorization;
        res.setHeader('cache-control', 'no-store');
        sendJson(
          res,
          200,
          await issueSubscription(
            db,
            realtimeDependencies.secret ?? config.jwtSecret,
            realtimeRoute[1]!,
            authorization?.startsWith('Bearer ') ? authorization.slice(7) : '',
            realtimeDependencies.isRevoked,
          ),
        );
        return;
      }

      const activityMetricsRoute = /^\/servers\/([^/]+)\/activity-metrics\/?$/.exec(pathname);
      if (activityMetricsRoute) {
        await metricsController.get(req, res, activityMetricsRoute[1]);
        return;
      }

      const memberGrowthRoute = /^\/servers\/([^/]+)\/member-growth\/?$/.exec(pathname);
      if (memberGrowthRoute) {
        await memberGrowthController.get(req, res, memberGrowthRoute[1]);
        return;
      }

      const memberRolesRoute = /^\/servers\/([^/]+)\/members\/([^/]+)\/roles\/?$/.exec(pathname);
      if (memberRolesRoute) {
        await rolesController.memberRoles(req, res, memberRolesRoute[1], memberRolesRoute[2]);
        return;
      }

      const membershipRoleRoute = /^\/servers\/([^/]+)\/members\/([^/]+)\/roles\/([^/]+)\/?$/.exec(
        pathname,
      );
      if (membershipRoleRoute) {
        await rolesController.membershipRole(
          req,
          res,
          membershipRoleRoute[1],
          membershipRoleRoute[2],
          membershipRoleRoute[3],
        );
        return;
      }

      const roleManagementContextRoute = /^\/servers\/([^/]+)\/roles\/management-context\/?$/.exec(
        pathname,
      );
      if (roleManagementContextRoute) {
        await rolesController.managementContext(req, res, roleManagementContextRoute[1]);
        return;
      }

      const defaultRoleRoute = /^\/servers\/([^/]+)\/default-role\/?$/.exec(pathname);
      if (defaultRoleRoute) {
        await rolesController.defaultRole(req, res, defaultRoleRoute[1]);
        return;
      }

      const roleOrderRoute = /^\/servers\/([^/]+)\/roles\/order\/?$/.exec(pathname);
      if (roleOrderRoute) {
        await rolesController.reorder(req, res, roleOrderRoute[1]);
        return;
      }

      const roleMembersRoute = /^\/servers\/([^/]+)\/roles\/([^/]+)\/members\/?$/.exec(pathname);
      if (roleMembersRoute) {
        await rolesController.listMembers(req, res, roleMembersRoute[1], roleMembersRoute[2]);
        return;
      }

      const rolePermissionsRoute = /^\/servers\/([^/]+)\/roles\/([^/]+)\/permissions\/?$/.exec(
        pathname,
      );
      if (rolePermissionsRoute) {
        await rolesController.updatePermissions(
          req,
          res,
          rolePermissionsRoute[1],
          rolePermissionsRoute[2],
        );
        return;
      }

      const serverPermissionsRoute = /^\/servers\/([^/]+)\/permissions\/?$/.exec(pathname);
      if (serverPermissionsRoute) {
        await rolesController.defaultPermissions(req, res, serverPermissionsRoute[1]);
        return;
      }

      const roleRoute = /^\/servers\/([^/]+)\/roles\/([^/]+)\/?$/.exec(pathname);
      if (roleRoute) {
        await rolesController.delete(req, res, roleRoute[1], roleRoute[2]);
        return;
      }

      const rolesRoute = /^\/servers\/([^/]+)\/roles\/?$/.exec(pathname);
      if (rolesRoute) {
        if (req.method === 'GET') await rolesController.list(req, res, rolesRoute[1]);
        else await rolesController.create(req, res, rolesRoute[1]);
        return;
      }

      const channelPermissionsRoute =
        /^\/servers\/([^/]+)\/channels\/([^/]+)\/permissions\/?$/.exec(pathname);
      const channelPermissionsBatchRoute =
        /^\/servers\/([^/]+)\/channels\/([^/]+)\/permissions\/batch\/?$/.exec(pathname);
      if (channelPermissionsBatchRoute) {
        await channelsController.batchRolePermissions(
          req,
          res,
          channelPermissionsBatchRoute[1],
          channelPermissionsBatchRoute[2],
        );
        return;
      }
      if (channelPermissionsRoute) {
        await channelsController.listRolePermissions(
          req,
          res,
          channelPermissionsRoute[1],
          channelPermissionsRoute[2],
        );
        return;
      }

      const channelRolePermissionsRoute =
        /^\/servers\/([^/]+)\/channels\/([^/]+)\/permissions\/roles\/([^/]+)\/?$/.exec(pathname);
      if (channelRolePermissionsRoute) {
        await channelsController.rolePermissions(
          req,
          res,
          channelRolePermissionsRoute[1],
          channelRolePermissionsRoute[2],
          channelRolePermissionsRoute[3],
        );
        return;
      }

      const channelVisibilityRoute = /^\/internal\/channels\/([^/]+)\/visibility\/?$/.exec(
        pathname,
      );
      if (channelVisibilityRoute) {
        await channelsController.channelVisibility(req, res, channelVisibilityRoute[1]);
        return;
      }

      // Qué canales de una lista ve un usuario (notifications: no leídos sin canales privados).
      const userVisibleChannelsRoute = /^\/internal\/users\/([^/]+)\/visible-channels\/?$/.exec(
        pathname,
      );
      if (userVisibleChannelsRoute) {
        await channelsController.userVisibleChannels(req, res, userVisibleChannelsRoute[1]);
        return;
      }

      const membershipRoute = /^\/internal\/channels\/([^/]+)\/membership\/?$/.exec(pathname);
      if (membershipRoute) {
        await channelsController.checkMembership(req, res, membershipRoute[1]);
        return;
      }

      if (/^\/internal\/emojis\/?$/.test(pathname)) {
        await emojisController.usable(req, res);
        return;
      }

      const resolveMentionsRoute = /^\/internal\/servers\/([^/]+)\/mentions\/?$/.exec(pathname);
      if (resolveMentionsRoute) {
        await membershipsController.resolveMentions(req, res, resolveMentionsRoute[1]);
        return;
      }

      if (/^\/staff\/metrics\/?$/.test(pathname)) {
        await platformMetricsController.get(req, res);
        return;
      }

      const staffUserDossierRoute = /^\/staff\/users\/([^/]+)\/dossier\/?$/.exec(pathname);
      if (staffUserDossierRoute) {
        await staffController.userDossier(req, res, staffUserDossierRoute[1]);
        return;
      }

      const staffServerDossierRoute =
        /^\/staff\/servers\/([^/]+)\/(dossier|activity-metrics)\/?$/.exec(pathname);
      if (staffServerDossierRoute) {
        const [, serverId, action] = staffServerDossierRoute;
        if (action === 'dossier') await staffController.serverDossier(req, res, serverId);
        else await staffController.serverActivity(req, res, serverId);
        return;
      }

      if (/^\/staff\/servers\/?$/.test(pathname)) {
        await staffController.listServers(req, res);
        return;
      }

      const staffServerActionRoute =
        /^\/staff\/servers\/([^/]+)\/(suspend|reactivate|suspensions)\/?$/.exec(pathname);
      if (staffServerActionRoute) {
        const [, serverId, action] = staffServerActionRoute;
        if (action === 'suspend') await staffController.suspend(req, res, serverId);
        else if (action === 'reactivate') await staffController.reactivate(req, res, serverId);
        else await staffController.listSuspensions(req, res, serverId);
        return;
      }

      const staffServerRoute = /^\/staff\/servers\/([^/]+)\/?$/.exec(pathname);
      if (staffServerRoute) {
        await staffController.deleteServer(req, res, staffServerRoute[1]);
        return;
      }

      if (/^\/ownership-transfers\/me\/?$/.test(pathname)) {
        await ownershipController.listCurrentUserPending(req, res);
        return;
      }

      // Antes que serverDetailRoute: "emojis" no es un serverId.
      if (/^\/servers\/emojis\/?$/.test(pathname)) {
        await emojisController.resolve(req, res);
        return;
      }

      // Antes que serverDetailRoute: "templates" no es un serverId.
      if (/^\/servers\/templates\/?$/.test(pathname)) {
        serversController.listTemplates(req, res);
        return;
      }

      if (/^\/servers\/me\/?$/.test(pathname)) {
        await serversController.listCurrentUser(req, res);
        return;
      }

      const commonServersRoute = /^\/servers\/common\/([^/]+)\/?$/.exec(pathname);
      if (commonServersRoute) {
        await serversController.listCommon(req, res, commonServersRoute[1]);
        return;
      }

      const leaveServerRoute = /^\/servers\/([^/]+)\/members\/me\/?$/.exec(pathname);
      if (leaveServerRoute) {
        await membershipsController.leave(req, res, leaveServerRoute[1]);
        return;
      }

      // Antes que memberTimeoutRoute: "me" no es un membershipId.
      const myTimeoutRoute = /^\/servers\/([^/]+)\/members\/me\/timeout\/?$/.exec(pathname);
      if (myTimeoutRoute) {
        await memberTimeoutsController.mine(req, res, myTimeoutRoute[1]);
        return;
      }

      const memberTimeoutRoute = /^\/servers\/([^/]+)\/members\/([^/]+)\/timeout\/?$/.exec(
        pathname,
      );
      if (memberTimeoutRoute) {
        await memberTimeoutsController.handle(
          req,
          res,
          memberTimeoutRoute[1],
          memberTimeoutRoute[2],
        );
        return;
      }

      const serverMembersRoute = /^\/servers\/([^/]+)\/members\/?$/.exec(pathname);
      const kickMemberRoute = /^\/servers\/([^/]+)\/members\/([^/]+)\/?$/.exec(pathname);
      if (kickMemberRoute) {
        await membershipsController.kick(req, res, kickMemberRoute[1], kickMemberRoute[2]);
        return;
      }
      if (serverMembersRoute) {
        await membershipsController.list(req, res, serverMembersRoute[1]);
        return;
      }

      const auditLogRoute = /^\/servers\/([^/]+)\/audit-log\/?$/.exec(pathname);
      if (auditLogRoute) {
        await auditLogController.list(req, res, auditLogRoute[1]);
        return;
      }

      const auditParticipantsRoute = /^\/servers\/([^/]+)\/audit-log\/participants\/?$/.exec(
        pathname,
      );
      if (auditParticipantsRoute) {
        await auditLogController.participants(req, res, auditParticipantsRoute[1]);
        return;
      }

      const serverBanRoute = /^\/servers\/([^/]+)\/bans\/([^/]+)\/?$/.exec(pathname);
      if (serverBanRoute) {
        await bansController.revoke(req, res, serverBanRoute[1], serverBanRoute[2]);
        return;
      }

      const serverBansRoute = /^\/servers\/([^/]+)\/bans\/?$/.exec(pathname);
      if (serverBansRoute) {
        if (req.method === 'GET') await bansController.list(req, res, serverBansRoute[1]);
        else await bansController.create(req, res, serverBansRoute[1]);
        return;
      }

      const serverWordFilterRoute = /^\/servers\/([^/]+)\/word-filter\/?$/.exec(pathname);
      if (serverWordFilterRoute) {
        await wordFilterController.handle(req, res, serverWordFilterRoute[1]);
        return;
      }

      const serverBoostRoute = /^\/servers\/([^/]+)\/boosts\/([^/]+)\/?$/.exec(pathname);
      if (serverBoostRoute) {
        await boostsController.item(req, res, serverBoostRoute[1], serverBoostRoute[2]);
        return;
      }

      const serverBoostsRoute = /^\/servers\/([^/]+)\/boosts\/?$/.exec(pathname);
      if (serverBoostsRoute) {
        await boostsController.collection(req, res, serverBoostsRoute[1]);
        return;
      }

      const serverEmojiRoute = /^\/servers\/([^/]+)\/emojis\/([^/]+)\/?$/.exec(pathname);
      if (serverEmojiRoute) {
        await emojisController.item(req, res, serverEmojiRoute[1], serverEmojiRoute[2]);
        return;
      }

      const serverEmojisRoute = /^\/servers\/([^/]+)\/emojis\/?$/.exec(pathname);
      if (serverEmojisRoute) {
        await emojisController.collection(req, res, serverEmojisRoute[1]);
        return;
      }

      const serverReportRoute = /^\/servers\/([^/]+)\/reports\/([^/]+)\/?$/.exec(pathname);
      if (serverReportRoute) {
        await reportsController.resolve(req, res, serverReportRoute[1], serverReportRoute[2]);
        return;
      }

      const serverReportsRoute = /^\/servers\/([^/]+)\/reports\/?$/.exec(pathname);
      if (serverReportsRoute) {
        await reportsController.collection(req, res, serverReportsRoute[1]);
        return;
      }

      if (/^\/servers\/?$/.test(pathname)) {
        await serversController.create(req, res);
        return;
      }

      const serverDetailRoute = /^\/servers\/([^/]+)\/?$/.exec(pathname);
      if (serverDetailRoute) {
        if (req.method === 'PATCH') await serversController.update(req, res, serverDetailRoute[1]);
        else await serversController.delete(req, res, serverDetailRoute[1]);
        return;
      }

      const ownershipActionRoute =
        /^\/servers\/([^/]+)\/ownership-transfers\/([^/]+)\/(accept|reject|cancel)\/?$/.exec(
          pathname,
        );
      if (ownershipActionRoute) {
        const [, serverId, transferId, action] = ownershipActionRoute;
        if (action === 'accept') {
          await ownershipController.accept(req, res, serverId, transferId);
        } else if (action === 'reject') {
          await ownershipController.reject(req, res, serverId, transferId);
        } else if (action === 'cancel') {
          await ownershipController.cancel(req, res, serverId, transferId);
        }
        return;
      }

      const ownershipTransferRoute = /^\/servers\/([^/]+)\/ownership-transfers\/?$/.exec(pathname);
      if (ownershipTransferRoute) {
        await ownershipController.create(req, res, ownershipTransferRoute[1]);
        return;
      }

      const invitationJoinRoute = /^\/invites\/([^/]+)\/join\/?$/.exec(pathname);
      if (invitationJoinRoute) {
        await invitationsController.join(req, res, invitationJoinRoute[1]);
        return;
      }

      const invitationPreviewRoute = /^\/invites\/([^/]+)\/?$/.exec(pathname);
      if (invitationPreviewRoute) {
        await invitationsController.preview(req, res, invitationPreviewRoute[1]);
        return;
      }

      const categoryDetailRoute = /^\/servers\/([^/]+)\/categories\/([^/]+)\/?$/.exec(pathname);
      if (categoryDetailRoute) {
        await categoriesController.update(req, res, categoryDetailRoute[1], categoryDetailRoute[2]);
        return;
      }
      const categoryRoute = /^\/servers\/([^/]+)\/categories\/?$/.exec(pathname);
      if (categoryRoute) {
        if (req.method === 'GET') await categoriesController.list(req, res, categoryRoute[1]);
        else await categoriesController.create(req, res, categoryRoute[1]);
        return;
      }
      const threadsRoute = /^\/servers\/([^/]+)\/channels\/([^/]+)\/threads\/?$/.exec(pathname);
      if (threadsRoute) {
        if (req.method === 'GET')
          await channelsController.listThreads(req, res, threadsRoute[1], threadsRoute[2]);
        else await channelsController.createThread(req, res, threadsRoute[1], threadsRoute[2]);
        return;
      }

      const threadRoute = /^\/servers\/([^/]+)\/threads\/([^/]+)\/?$/.exec(pathname);
      if (threadRoute) {
        if (req.method === 'GET')
          await channelsController.getThread(req, res, threadRoute[1], threadRoute[2]);
        else if (req.method === 'PATCH')
          await channelsController.updateThread(req, res, threadRoute[1], threadRoute[2]);
        else await channelsController.deleteThread(req, res, threadRoute[1], threadRoute[2]);
        return;
      }

      const channelDetailRoute = /^\/servers\/([^/]+)\/channels\/([^/]+)\/?$/.exec(pathname);
      if (channelDetailRoute) {
        if (req.method === 'DELETE') {
          await channelsController.delete(req, res, channelDetailRoute[1], channelDetailRoute[2]);
          return;
        }
        await channelsController.update(req, res, channelDetailRoute[1], channelDetailRoute[2]);
        return;
      }

      const channelRoute = /^\/servers\/([^/]+)\/channels\/?$/.exec(pathname);
      if (channelRoute) {
        if (req.method === 'GET') {
          await channelsController.list(req, res, channelRoute[1]);
          return;
        }
        await channelsController.create(req, res, channelRoute[1]);
        return;
      }

      const invitationRoute = /^\/servers\/([^/]+)\/invites\/?$/.exec(pathname);
      if (invitationRoute) {
        await invitationsController.create(req, res, invitationRoute[1]);
        return;
      }

      const invitationRevocationRoute = /^\/servers\/([^/]+)\/invites\/([^/]+)\/?$/.exec(pathname);
      if (invitationRevocationRoute) {
        await invitationsController.revoke(
          req,
          res,
          invitationRevocationRoute[1],
          invitationRevocationRoute[2],
        );
        return;
      }

      if (pathname === '/livez') {
        if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
        sendJson(res, 200, { status: 'ok' });
        return;
      }

      if (pathname === '/readyz') {
        if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
        try {
          await db.server.findFirst({ select: { id: true } });

          sendJson(res, 200, { status: 'ready' });
        } catch (error) {
          logger.error({ err: error }, 'readiness check failed');

          sendJson(res, 503, { status: 'not ready' });
        }

        return;
      }

      throw new NotFoundError('route not found');
    }, logger),
  );
};
