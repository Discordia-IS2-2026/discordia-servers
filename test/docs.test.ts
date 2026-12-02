import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { openapi } from '../src/docs/openapi.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('Swagger documentation is available without database access', async (t) => {
  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  for (const path of ['/docs', '/docs/']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await response.text(), /SwaggerUIBundle/);
  }
  const response = await fetch(`${base}/openapi.json`);
  assert.equal(response.status, 200);
  const spec = await response.json();
  assert.equal(spec.openapi, '3.0.3');
  assert.equal(
    spec.paths['/servers/{serverId}/channels'].get.responses['200'].content['application/json']
      .schema.items.$ref,
    '#/components/schemas/VisibleChannel',
  );
  assert.deepEqual(spec.components.schemas.VisibleChannel.allOf[1].required, [
    'effectivePermissions',
  ]);
  assert.deepEqual(Object.keys(spec.paths).sort(), [
    '/internal/channels/{channelId}/membership',
    '/internal/channels/{channelId}/visibility',
    '/internal/emojis',
    '/internal/servers/{serverId}/mentions',
    '/internal/users/{userId}/visible-channels',
    '/invites/{code}',
    '/invites/{code}/join',
    '/livez',
    '/ownership-transfers/me',
    '/readyz',
    '/servers',
    '/servers/common/{userId}',
    '/servers/emojis',
    '/servers/me',
    '/servers/templates',
    '/servers/{serverId}',
    '/servers/{serverId}/audit-log',
    '/servers/{serverId}/audit-log/participants',
    '/servers/{serverId}/bans',
    '/servers/{serverId}/bans/{userId}',
    '/servers/{serverId}/boosts',
    '/servers/{serverId}/boosts/{boostId}',
    '/servers/{serverId}/categories',
    '/servers/{serverId}/categories/{categoryId}',
    '/servers/{serverId}/channels',
    '/servers/{serverId}/channels/{channelId}',
    '/servers/{serverId}/channels/{channelId}/permissions',
    '/servers/{serverId}/channels/{channelId}/permissions/batch',
    '/servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}',
    '/servers/{serverId}/channels/{channelId}/threads',
    '/servers/{serverId}/default-role',
    '/servers/{serverId}/emojis',
    '/servers/{serverId}/emojis/{emojiId}',
    '/servers/{serverId}/invites',
    '/servers/{serverId}/invites/{invitationId}',
    '/servers/{serverId}/members',
    '/servers/{serverId}/members/me',
    '/servers/{serverId}/members/me/timeout',
    '/servers/{serverId}/members/{membershipId}',
    '/servers/{serverId}/members/{membershipId}/roles',
    '/servers/{serverId}/members/{membershipId}/roles/{roleId}',
    '/servers/{serverId}/members/{membershipId}/timeout',
    '/servers/{serverId}/ownership-transfers',
    '/servers/{serverId}/ownership-transfers/{transferId}/accept',
    '/servers/{serverId}/ownership-transfers/{transferId}/cancel',
    '/servers/{serverId}/ownership-transfers/{transferId}/reject',
    '/servers/{serverId}/permissions',
    '/servers/{serverId}/reports',
    '/servers/{serverId}/reports/{reportId}',
    '/servers/{serverId}/roles',
    '/servers/{serverId}/roles/management-context',
    '/servers/{serverId}/roles/order',
    '/servers/{serverId}/roles/{roleId}',
    '/servers/{serverId}/roles/{roleId}/members',
    '/servers/{serverId}/roles/{roleId}/permissions',
    '/servers/{serverId}/threads/{threadId}',
    '/servers/{serverId}/word-filter',
    '/staff/servers',
    '/staff/servers/{serverId}',
    '/staff/servers/{serverId}/activity-metrics',
    '/staff/servers/{serverId}/dossier',
    '/staff/servers/{serverId}/reactivate',
    '/staff/servers/{serverId}/suspend',
    '/staff/servers/{serverId}/suspensions',
    '/staff/users/{userId}/dossier',
  ]);
  assert.deepEqual(spec.paths['/staff/users/{userId}/dossier'].get.security, [{ StaffBearer: [] }]);
  assert.deepEqual(spec.paths['/servers/{serverId}/audit-log'].get.security, [
    { AccessBearer: [] },
  ]);
  assert.deepEqual(spec.paths['/servers/{serverId}/audit-log/participants'].get.security, [
    { AccessBearer: [] },
  ]);
  assert.deepEqual(spec.paths['/staff/servers/{serverId}/dossier'].get.security, [
    { StaffBearer: [] },
  ]);
  assert.deepEqual(spec.paths['/staff/servers/{serverId}/activity-metrics'].get.security, [
    { StaffBearer: [] },
  ]);
  assert.deepEqual(spec.components.schemas.CreateServer.required, ['name']);
  const updateServer = spec.paths['/servers/{serverId}'].patch;
  assert.equal(updateServer.operationId, 'updateServer');
  assert.equal(
    updateServer.requestBody.content['application/json'].schema.$ref,
    '#/components/schemas/UpdateServerRequest',
  );
  assert.deepEqual(Object.keys(updateServer.responses).sort(), [
    '200',
    '400',
    '401',
    '403',
    '404',
    '405',
    '413',
    '415',
    '500',
  ]);
  assert.deepEqual(Object.keys(spec.components.schemas.UpdateServerRequest.properties).sort(), [
    'bannerUrl',
    'iconUrl',
    'name',
  ]);
  assert.equal(spec.components.schemas.UpdateServerRequest.additionalProperties, false);
  assert.ok(spec.components.schemas.Server.required.includes('bannerUrl'));
  assert.ok(spec.components.schemas.ServerListItem.required.includes('bannerUrl'));
  const deleteRole = spec.paths['/servers/{serverId}/roles/{roleId}'].delete;
  assert.equal(deleteRole.operationId, 'deleteRole');
  assert.equal(deleteRole.responses['204'].content, undefined);
  assert.deepEqual(deleteRole.responses['405'].headers.Allow.schema.enum, ['DELETE']);
  const roleMembers = spec.paths['/servers/{serverId}/roles/{roleId}/members'].get;
  assert.equal(roleMembers.operationId, 'listRoleMembers');
  assert.deepEqual(roleMembers.security, [{ MockUserId: [] }]);
  assert.deepEqual(roleMembers.responses['405'].headers.Allow.schema.enum, ['GET']);
  assert.equal(
    roleMembers.responses['200'].headers['Cache-Control'].schema.enum[0],
    'private, no-store',
  );
  assert.equal(
    roleMembers.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/RoleMemberList',
  );
  assert.deepEqual(spec.components.schemas.RoleMemberList.required, [
    'data',
    'nextCursor',
    'total',
  ]);
  assert.equal(
    roleMembers.parameters.find((p: { name: string }) => p.name === 'limit').schema.maximum,
    100,
  );
  const memberRoles = spec.paths['/servers/{serverId}/members/{membershipId}/roles'].get;
  assert.equal(memberRoles.operationId, 'getMemberRoles');
  assert.deepEqual(memberRoles.security, [{ MockUserId: [] }]);
  assert.deepEqual(memberRoles.responses['405'].headers.Allow.schema.enum, ['GET']);
  assert.equal(
    memberRoles.responses['200'].headers['Cache-Control'].schema.enum[0],
    'private, no-store',
  );
  assert.equal(
    memberRoles.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/MemberRolesContext',
  );
  assert.deepEqual(spec.components.schemas.MemberRolesContext.required, [
    'serverId',
    'membershipId',
    'roles',
  ]);
  assert.deepEqual(spec.components.schemas.MemberRoleUnavailableReason.enum, [
    'MISSING_MANAGE_ROLES_PERMISSION',
    'TARGET_PROTECTED',
    'INSUFFICIENT_ROLE_HIERARCHY',
    'ROLE_PERMISSIONS_OUT_OF_SCOPE',
    'ROLE_ALREADY_ASSIGNED',
    'ROLE_NOT_ASSIGNED',
    null,
  ]);
  const management = spec.paths['/servers/{serverId}/roles/management-context'].get;
  assert.equal(management.operationId, 'getRoleManagementContext');
  assert.deepEqual(management.security, [{ MockUserId: [] }]);
  assert.deepEqual(management.responses['405'].headers.Allow.schema.enum, ['GET']);
  assert.equal(
    management.responses['200'].headers['Cache-Control'].schema.enum[0],
    'private, no-store',
  );
  assert.equal(
    management.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/RoleManagementContext',
  );
  assert.deepEqual(spec.components.schemas.RoleManagementContext.required, [
    'serverId',
    'defaultRoleId',
    'actor',
    'roles',
  ]);
  const defaultRole = spec.paths['/servers/{serverId}/default-role'].put;
  assert.equal(defaultRole.operationId, 'setServerDefaultRole');
  assert.deepEqual(defaultRole.responses['405'].headers.Allow.schema.enum, ['PUT']);
  assert.deepEqual(spec.components.schemas.SetDefaultRole.required, ['roleId']);
  assert.equal(spec.components.schemas.SetDefaultRole.properties.roleId.nullable, true);
  assert.deepEqual(spec.components.schemas.DefaultRole.required, ['serverId', 'defaultRoleId']);
  assert.equal(
    spec.components.schemas.RoleManagementContext.properties.defaultRoleId.nullable,
    true,
  );
  assert.equal(
    spec.components.schemas.RoleManagementContext.properties.actor.properties.highestRolePosition
      .nullable,
    true,
  );
  const managementCapabilities =
    spec.components.schemas.RoleWithManagementCapabilities.properties.capabilities;
  for (const field of [
    'canEditPermissions',
    'selectablePermissions',
    'requiredPermissions',
    'canAssignToEligibleMembers',
    'canRemoveFromEligibleMembers',
    'canReorder',
  ])
    assert.ok(managementCapabilities.required.includes(field));
  const reorder = spec.paths['/servers/{serverId}/roles/order'].put;
  assert.equal(reorder.operationId, 'reorderRoles');
  assert.deepEqual(reorder.security, [{ MockUserId: [] }]);
  assert.deepEqual(reorder.responses['405'].headers.Allow.schema.enum, ['PUT']);
  assert.equal(spec.components.schemas.ReorderRoles.properties.roleIds.uniqueItems, true);
  assert.equal(
    reorder.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/RoleOrder',
  );
  const channelPermissions =
    spec.paths['/servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}'];
  assert.deepEqual(
    channelPermissions.parameters.map((parameter: { name: string }) => parameter.name),
    ['serverId', 'channelId', 'roleId'],
  );
  for (const method of ['get', 'put', 'delete']) {
    assert.deepEqual(channelPermissions[method].security, [{ MockUserId: [] }]);
    assert.ok(channelPermissions[method].responses[method === 'delete' ? '204' : '200']);
    for (const status of ['400', '401', '403', '404', '405', '409', '500'])
      assert.ok(channelPermissions[method].responses[status].content['application/problem+json']);
  }
  assert.deepEqual(spec.components.schemas.ChannelRolePermissionsInput.required, ['allow', 'deny']);
  assert.equal(spec.components.schemas.ChannelRolePermissionsInput.additionalProperties, false);
  assert.deepEqual(
    spec.components.schemas.ChannelRolePermissionsInput.properties.allow.items.enum,
    [
      'VIEW_CHANNEL',
      'SEND_MESSAGES',
      'MENTION_ROLES',
      'MENTION_EVERYONE',
      'PIN_MESSAGES',
      'MANAGE_MESSAGES',
      'CONNECT_VOICE',
    ],
  );
  const aggregate = spec.paths['/servers/{serverId}/channels/{channelId}/permissions'].get;
  assert.equal(aggregate.operationId, 'listChannelRolePermissions');
  assert.deepEqual(aggregate.security, [{ MockUserId: [] }]);
  assert.ok(
    spec.components.schemas.ChannelPermissions.properties.data.items.required.includes(
      'configured',
    ),
  );
  assert.equal(aggregate.responses['405'].headers.Allow.schema.enum[0], 'GET');
  assert.ok(spec.components.schemas.ChannelPermissions.required.includes('version'));
  assert.equal(spec.components.schemas.ChannelPermissions.properties.version.minimum, 0);
  const batch = spec.paths['/servers/{serverId}/channels/{channelId}/permissions/batch'].put;
  assert.deepEqual(batch.security, [{ MockUserId: [] }]);
  assert.deepEqual(batch.responses['405'].headers.Allow.schema.enum, ['PUT']);
  assert.equal(
    batch.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/ChannelPermissions',
  );
  assert.deepEqual(spec.components.schemas.BatchChannelPermissionsInput.required, [
    'expectedVersion',
    'changes',
  ]);
  assert.equal(
    spec.components.schemas.BatchChannelPermissionsInput.properties.changes.maxItems,
    50,
  );
  assert.equal(spec.components.schemas.BatchChannelPermissionsInput.properties.changes.minItems, 1);
  assert.ok(spec.components.schemas.ProblemDetails.properties.code);
  assert.equal(
    spec.paths['/servers/{serverId}/permissions'].put.requestBody.content['application/json'].schema
      .$ref,
    '#/components/schemas/UpdateDefaultPermissions',
  );
  assert.equal(
    spec.components.schemas.UpdateDefaultPermissions.properties.permissions.items.enum.includes(
      'ADMINISTRATOR',
    ),
    false,
  );
  assert.equal(
    spec.components.schemas.DefaultPermissions.properties.permissions.items.enum.includes(
      'ADMINISTRATOR',
    ),
    false,
  );
  const editPermissions = spec.paths['/servers/{serverId}/roles/{roleId}/permissions'].put;
  for (const schema of ['UpdateDefaultPermissions', 'DefaultPermissions']) {
    const permissions = spec.components.schemas[schema].properties.permissions.items.enum;
    assert.equal(permissions.includes('MANAGE_ROLES'), false);
    assert.equal(permissions.includes('MANAGE_MESSAGES'), false);
    assert.equal(permissions.includes('CREATE_INVITES'), true);
  }
  const channelPermissionCatalog =
    spec.components.schemas.ChannelRolePermissionsInput.properties.allow.items.enum;
  assert.equal(channelPermissionCatalog.includes('MANAGE_ROLES'), false);
  assert.equal(channelPermissionCatalog.includes('CREATE_INVITES'), false);
  assert.equal(editPermissions.operationId, 'updateRolePermissions');
  assert.equal(
    editPermissions.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/Role',
  );
  assert.deepEqual(spec.components.schemas.UpdateRolePermissions.required, ['permissions']);
  assert.equal(spec.components.schemas.UpdateRolePermissions.additionalProperties, false);
  assert.deepEqual(
    spec.components.schemas.UpdateRolePermissions.properties.permissions.items.enum,
    [
      'ADMINISTRATOR',
      'MANAGE_ROLES',
      'CREATE_INVITES',
      'VIEW_CHANNEL',
      'SEND_MESSAGES',
      'CONNECT_VOICE',
      'MENTION_ROLES',
      'MENTION_EVERYONE',
      'PIN_MESSAGES',
      'MANAGE_MESSAGES',
      'MANAGE_EMOJIS',
    ],
  );
  for (const status of ['400', '401', '403', '404', '405', '500'])
    assert.ok(editPermissions.responses[status].content['application/problem+json']);
  const assignment = spec.paths['/servers/{serverId}/members/{membershipId}/roles/{roleId}'];
  assert.deepEqual(
    assignment.parameters.map((parameter: { name: string }) => parameter.name),
    ['serverId', 'membershipId', 'roleId'],
  );
  for (const method of ['put', 'delete']) {
    assert.ok(assignment[method].responses['204']);
    assert.equal(assignment[method].responses['204'].content, undefined);
    assert.equal(assignment[method].requestBody, undefined);
    assert.deepEqual(assignment[method].security, [{ MockUserId: [] }]);
    for (const status of ['400', '401', '403', '404', '405', '409', '500']) {
      assert.ok(assignment[method].responses[status].content['application/problem+json']);
    }
  }
  const createRole = spec.paths['/servers/{serverId}/roles'].post;
  assert.equal(createRole.operationId, 'createRole');
  assert.equal(
    createRole.responses['201'].content['application/json'].schema.$ref,
    '#/components/schemas/Role',
  );
  assert.deepEqual(spec.components.schemas.CreateRole.required, ['name']);
  assert.equal(spec.components.schemas.CreateRole.additionalProperties, false);
  assert.equal(spec.components.schemas.CreateRole.properties.name.maxLength, 100);
  assert.equal(spec.components.schemas.Role.properties.permissions.items.type, 'string');
  for (const status of ['400', '401', '403', '404', '405', '409', '500']) {
    assert.ok(createRole.responses[status].content['application/problem+json']);
  }
  assert.ok(spec.paths['/servers/{serverId}/categories'].get.responses['200']);
  assert.ok(spec.paths['/servers/{serverId}/categories'].post.responses['201']);
  assert.ok(spec.paths['/servers/{serverId}/categories/{categoryId}'].patch.responses['200']);
  assert.ok(spec.paths['/servers/{serverId}/categories/{categoryId}'].patch.responses['403']);
  assert.deepEqual(spec.components.schemas.UpdateCategory.required, ['position']);
  assert.equal(spec.components.schemas.UpdateCategory.properties.position.minimum, 0);
  assert.equal(spec.components.schemas.UpdateChannel.properties.position.minimum, 0);
  assert.equal(spec.components.schemas.UpdateChannel.properties.categoryId.nullable, true);
  assert.deepEqual(
    spec.paths['/servers/{serverId}/channels/{channelId}'].patch.requestBody.content[
      'application/json'
    ].examples.removeCategory.value,
    { categoryId: null },
  );
  const membership = spec.paths['/internal/channels/{channelId}/membership'].get;
  assert.equal(membership.operationId, 'checkChannelMembership');
  assert.equal(
    membership.responses['200'].content['application/json'].schema.properties.allowed.type,
    'boolean',
  );
  const membershipSchema = membership.responses['200'].content['application/json'].schema;
  assert.deepEqual(
    membershipSchema.properties.permissions.items.enum,
    spec.components.schemas.UpdateRolePermissions.properties.permissions.items.enum,
  );
  assert.deepEqual(
    membership.responses['200'].content['application/json'].examples.noViewPermission.value
      .permissions,
    ['SEND_MESSAGES'],
  );
  assert.equal(
    membership.responses['200'].content['application/json'].examples.noViewPermission.value.allowed,
    false,
  );
  assert.deepEqual(membershipSchema.required, [
    'allowed',
    'serverId',
    'channelType',
    'permissions',
    'blockedWords',
  ]);
  assert.deepEqual(membershipSchema.properties.serverId, {
    type: 'string',
    format: 'uuid',
    description: 'Servidor al que pertenece el canal.',
  });
  assert.deepEqual(membership.security, []);
  for (const status of ['400', '404', '405', '500']) {
    assert.ok(membership.responses[status].content['application/problem+json']);
  }
  assert.equal(spec.components.schemas.CreateServer.properties.name.maxLength, 100);
  assert.equal(spec.components.schemas.CreateServer.properties.iconUrl.nullable, true);
  assert.equal(spec.components.schemas.CreateServer.properties.iconUrl.format, undefined);
  assert.ok(spec.components.schemas.Server.required.includes('iconUrl'));
  assert.ok(spec.paths['/servers/{serverId}/channels/{channelId}'].patch.responses['403']);
  assert.equal(spec.paths['/servers/{serverId}/channels/{channelId}'].get, undefined);
  assert.equal(spec.components.schemas.UpdateChannel.minProperties, 1);
  assert.deepEqual(spec.components.schemas.CreateChannel.required, ['name', 'type']);
  assert.equal(spec.components.securitySchemes.MockUserId.name, 'X-User-Id');
  assert.ok(spec.paths['/servers'].post.responses['201']);
  assert.ok(spec.paths['/servers/{serverId}/channels'].post.responses['201']);
  assert.ok(spec.paths['/servers/{serverId}/invites'].post.responses['201']);
  assert.ok(spec.paths['/servers/{serverId}/invites/{invitationId}'].delete.responses['200']);
  assert.ok(spec.paths['/invites/{code}/join'].post.responses['200']);
  assert.ok(spec.paths['/invites/{code}'].get.responses['200']);
  assert.ok(spec.paths['/invites/{code}'].get.responses['401']);
  assert.ok(spec.paths['/servers/me'].get.responses['200']);
  assert.ok(spec.paths['/servers/me'].get.responses['401']);
  const members = spec.paths['/servers/{serverId}/members'].get;
  assert.equal(members.operationId, 'listServerMembers');
  assert.equal(
    members.parameters.find(({ name }: { name: string }) => name === 'limit').schema.default,
    50,
  );
  assert.equal(
    members.parameters.find(({ name }: { name: string }) => name === 'limit').schema.maximum,
    100,
  );
  assert.match(members.description, /owner y los miembros autenticados/);
  assert.ok(members.responses['401'].content['application/problem+json']);
  assert.ok(members.responses['403'].content['application/problem+json']);
  assert.match(members.responses['403'].description, /no pertenece al servidor/);
  assert.deepEqual(spec.components.schemas.Member.required, ['membershipId', 'userId', 'joinedAt']);
  assert.deepEqual(spec.components.schemas.MemberList.required, ['data', 'nextCursor']);
  const leave = spec.paths['/servers/{serverId}/members/me'].delete;
  assert.equal(leave.operationId, 'leaveServer');
  assert.ok(leave.responses['200'].content['application/json']);
  assert.ok(leave.responses['409'].content['application/problem+json']);
  const kick = (spec as typeof openapi).paths['/servers/{serverId}/members/{membershipId}'].delete;
  assert.equal(kick.operationId, 'kickServerMember');
  assert.deepEqual(kick.responses['204'], { description: 'Miembro expulsado. Sin cuerpo.' });
  for (const status of ['400', '401', '403', '404', '409'] as const)
    assert.ok(kick.responses[status].content['application/problem+json']);
  assert.match(kick.description, /ADMINISTRATOR/);
  assert.match(kick.description, /KICKED/);
  const timeout = (spec as typeof openapi).paths[
    '/servers/{serverId}/members/{membershipId}/timeout'
  ];
  assert.equal(timeout.put.operationId, 'timeOutServerMember');
  assert.equal(timeout.delete.operationId, 'liftServerMemberTimeout');
  assert.ok(timeout.put.responses['200'].content['application/json']);
  assert.deepEqual(timeout.delete.responses['204'], {
    description: 'El miembro no queda aislado. Sin cuerpo.',
  });
  for (const status of ['400', '401', '403', '404', '409'] as const) {
    assert.ok(timeout.put.responses[status].content['application/problem+json']);
    assert.ok(timeout.delete.responses[status].content['application/problem+json']);
  }
  assert.deepEqual(
    spec.components.schemas.SetMemberTimeout.properties.durationSeconds.enum,
    [60, 300, 600, 3600, 86400, 604800],
  );
  assert.deepEqual(spec.components.schemas.MemberTimeout.required, ['userId', 'until']);
  const myTimeout = (spec as typeof openapi).paths['/servers/{serverId}/members/me/timeout'].get;
  assert.equal(myTimeout.operationId, 'getMyMemberTimeout');
  assert.ok(myTimeout.responses['200'].content['application/json']);
  assert.deepEqual(spec.components.schemas.MyMemberTimeout.required, ['timedOutUntil']);
  assert.deepEqual(spec.components.schemas.MemberTimeoutUpdatedEvent.properties.type.enum, [
    'member.timeout.updated',
  ]);
  assert.deepEqual(spec.components.schemas.MemberTimeoutExpiredEvent.properties.type.enum, [
    'member.timeout.expired',
  ]);
  assert.deepEqual(spec.components.schemas.LeaveServerResponse.required, ['serverId', 'leftNow']);
  assert.deepEqual(spec.components.schemas.MembershipRevokedPayload.required, [
    'membershipId',
    'serverId',
    'userId',
    'revokedAt',
    'reason',
  ]);
  assert.deepEqual(spec.components.schemas.MembershipRevokedPayload.properties.reason.enum, [
    'LEFT',
    'BANNED',
    'KICKED',
  ]);
  const bans = spec.paths['/servers/{serverId}/bans'];
  assert.equal(bans.get.operationId, 'listServerBans');
  assert.equal(bans.post.operationId, 'banServerMember');
  assert.equal(
    bans.get.parameters.find(({ name }: { name: string }) => name === 'limit').schema.maximum,
    100,
  );
  for (const status of ['201', '200']) {
    assert.equal(
      bans.post.responses[status].content['application/json'].schema.$ref,
      '#/components/schemas/Ban',
    );
  }
  for (const status of ['400', '403', '404', '409']) {
    assert.ok(bans.post.responses[status].content['application/problem+json']);
  }
  const revokeBan = spec.paths['/servers/{serverId}/bans/{userId}'].delete;
  assert.equal(revokeBan.operationId, 'revokeServerBan');
  assert.ok(revokeBan.responses['204']);
  assert.ok(revokeBan.responses['403'].content['application/problem+json']);
  assert.ok(revokeBan.responses['404'].content['application/problem+json']);
  assert.deepEqual(spec.components.schemas.CreateBan.required, ['userId']);
  assert.equal(spec.components.schemas.CreateBan.properties.reason.maxLength, 512);
  assert.deepEqual(spec.components.schemas.Ban.required, [
    'id',
    'serverId',
    'userId',
    'bannedBy',
    'reason',
    'createdAt',
  ]);
  assert.deepEqual(spec.components.schemas.BanList.required, ['data', 'nextCursor']);
  assert.deepEqual(spec.components.schemas.OwnershipTransferredPayload.required, [
    'transferId',
    'serverId',
    'previousOwnerId',
    'newOwnerId',
    'transferredAt',
  ]);
  assert.equal(
    spec.paths['/invites/{code}/join'].post.parameters[0].schema.pattern,
    '^[A-Za-z0-9_-]{32}$',
  );
  assert.deepEqual(spec.components.schemas.JoinInvitation.required, ['serverId', 'alreadyMember']);
  assert.deepEqual(spec.components.schemas.InvitationPreview.required, [
    'serverId',
    'serverName',
    'serverIconUrl',
  ]);
  assert.deepEqual(spec.components.schemas.ServerList.required, ['data']);
  assert.equal(spec.components.schemas.CreateInvitation.properties.maxUses.minimum, 1);
  assert.equal(spec.components.schemas.Invitation.properties.code.minLength, 32);
  assert.deepEqual(spec.components.schemas.ProblemDetails.required, [
    'type',
    'title',
    'status',
    'detail',
    'instance',
  ]);
  assert.ok(spec.paths['/servers'].post.responses['400'].content['application/problem+json']);
  assert.equal(spec.components.schemas.Error, undefined);
  for (const [path, contentType] of [
    ['swagger-ui.css', 'text/css'],
    ['swagger-ui-bundle.js', 'text/javascript'],
  ]) {
    const asset = await fetch(`${base}/docs/${path}`);
    assert.equal(asset.status, 200);
    assert.ok(asset.headers.get('content-type')?.startsWith(contentType!));
    assert.ok((await asset.text()).length > 1000);
  }
  const head = await fetch(`${base}/docs`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  await assertProblemDetails(await fetch(`${base}/docs/package.json?token=must-not-appear`), {
    status: 404,
    detail: 'route not found',
    instance: '/docs/package.json',
  });
  const invalid = await fetch(`${base}/openapi.json`, { method: 'POST' });
  await assertProblemDetails(invalid, {
    status: 405,
    detail: 'method not allowed',
    instance: '/openapi.json',
  });
  assert.equal(invalid.headers.get('allow'), 'GET, HEAD');
});
