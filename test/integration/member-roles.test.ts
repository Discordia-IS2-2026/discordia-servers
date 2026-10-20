import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import type { MemberRolesResponseDto } from '../../src/modules/roles/dtos/member-roles-response.dto.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('member role context reads PostgreSQL assignments and agrees with recipient-aware mutations', async (t) => {
  const owner = randomUUID(),
    admin = randomUUID(),
    manager = randomUUID(),
    member = randomUUID(),
    outsider = randomUUID();
  const server = await prisma.server.create({
    data: { name: 'Member role context', ownerId: owner, defaultPermissions: ['VIEW_CHANNEL'] },
  });
  const foreign = await prisma.server.create({
    data: { name: 'Foreign member context', ownerId: outsider },
  });
  const app = createApp();
  t.after(async () => {
    if (app.listening)
      await new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      );
    await prisma.server.deleteMany({ where: { id: { in: [server.id, foreign.id] } } });
    await prisma.$disconnect();
  });
  const roles = [];
  for (const [name, permissions] of [
    ['Ordinary', ['VIEW_CHANNEL']],
    ['Privileged', ['CONNECT_VOICE']],
    ['Manager', ['MANAGE_ROLES', 'SEND_MESSAGES']],
    ['Admin', ['ADMINISTRATOR']],
    ['Superior', []],
  ] as [string, string[]][])
    roles.push(
      await prisma.role.create({
        data: { serverId: server.id, name, permissions, position: roles.length },
      }),
    );
  const [ordinary, privileged, managerRole, adminRole, superiorRole] = roles;
  const memberships = new Map<string, string>();
  const superior = randomUUID();
  for (const userId of [owner, admin, manager, member, superior]) {
    const membership = await prisma.membership.create({ data: { serverId: server.id, userId } });
    memberships.set(userId, membership.id);
  }
  const recipient = memberships.get(member)!;
  const foreignMembership = await prisma.membership.create({
    data: { serverId: foreign.id, userId: outsider },
  });
  const foreignRole = await prisma.role.create({
    data: {
      serverId: foreign.id,
      name: 'Foreign administrator',
      position: 0,
      permissions: ['ADMINISTRATOR'],
    },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: memberships.get(admin)!, roleId: adminRole!.id },
      { membershipId: memberships.get(manager)!, roleId: managerRole!.id },
      { membershipId: memberships.get(superior)!, roleId: superiorRole!.id },
      { membershipId: recipient, roleId: ordinary!.id },
      // Existing schema permits malformed direct cross-server rows; reads must ignore them.
      { membershipId: recipient, roleId: foreignRole.id },
    ],
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${server.id}`;
  const request = (actor: string, target = recipient, method = 'GET', roleId?: string) =>
    fetch(`${base}/members/${target}/roles${roleId ? `/${roleId}` : ''}`, {
      method,
      headers: { 'x-user-id': actor },
    });
  const context = async (actor: string, target = recipient): Promise<MemberRolesResponseDto> => {
    const response = await request(actor, target);
    assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.json();
  };
  const snapshot = async () => ({
    roles: await prisma.role.findMany({ where: { serverId: server.id }, orderBy: { id: 'asc' } }),
    assignments: await prisma.membershipRole.findMany({
      where: { membership: { serverId: server.id } },
      orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
    }),
    outbox: await prisma.outboxEvent.count({
      where: { payload: { path: ['serverId'], equals: server.id } },
    }),
  });

  await t.test(
    'reads all and only server roles, stably ordered, without persistence effects',
    async () => {
      const before = await snapshot();
      for (const actor of [owner, admin, manager, member]) {
        const result = await context(actor);
        assert.equal(result.membershipId, recipient);
        assert.deepEqual(
          result.roles.map((role) => role.roleId),
          [...roles].reverse().map((role) => role.id),
        );
        assert.equal(result.roles.find((role) => role.roleId === ordinary!.id)!.assigned, true);
        const rich = result.roles.find((role) => role.roleId === privileged!.id)!;
        assert.equal(rich.canAssign, actor === owner || actor === admin);
        if (actor === manager)
          assert.equal(rich.assignUnavailableReason, 'ROLE_PERMISSIONS_OUT_OF_SCOPE');
        if (actor === member)
          assert.ok(result.roles.every((role) => !role.canAssign && !role.canRemove));
      }
      assert.deepEqual(await snapshot(), before);
    },
  );
  await t.test('isolation rejects outsiders, missing and foreign memberships', async () => {
    await assertProblemDetails(await request(outsider), { status: 403 });
    await assertProblemDetails(await request(owner, foreignMembership.id), { status: 404 });
    await assertProblemDetails(await request(owner, randomUUID()), { status: 404 });
    const other = await fetch(
      `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${foreign.id}/members/${recipient}/roles`,
      { headers: { 'x-user-id': outsider } },
    );
    await assertProblemDetails(other, { status: 404 });
  });
  await t.test(
    'real PUT and DELETE agree with every policy restriction exposed for each actor and target',
    async () => {
      for (const actor of [owner, admin, manager, member]) {
        for (const target of [
          recipient,
          memberships.get(owner)!,
          memberships.get(actor)!,
          memberships.get(superior)!,
        ]) {
          const result = await context(actor, target);
          for (const row of result.roles) {
            for (const method of ['PUT', 'DELETE']) {
              const reason =
                method === 'PUT' ? row.assignUnavailableReason : row.removeUnavailableReason;
              if (
                reason !== null &&
                reason !== 'ROLE_ALREADY_ASSIGNED' &&
                reason !== 'ROLE_NOT_ASSIGNED'
              ) {
                await assertProblemDetails(await request(actor, target, method, row.roleId), {
                  status: 403,
                });
              }
            }
          }
        }
      }
      for (const actor of [owner, admin, manager]) {
        assert.equal((await request(actor, recipient, 'DELETE', ordinary!.id)).status, 204);
        const unassigned = (await context(actor)).roles.find(
          (role) => role.roleId === ordinary!.id,
        )!;
        assert.equal(unassigned.canAssign, true);
        assert.equal(unassigned.removeUnavailableReason, 'ROLE_NOT_ASSIGNED');
        assert.equal((await request(actor, recipient, 'PUT', ordinary!.id)).status, 204);
        const assigned = (await context(actor)).roles.find((role) => role.roleId === ordinary!.id)!;
        assert.equal(assigned.canRemove, true);
        assert.equal(assigned.assignUnavailableReason, 'ROLE_ALREADY_ASSIGNED');
        // UI hides no-op actions; HTTP mutations preserve their existing idempotence.
        assert.equal((await request(actor, recipient, 'PUT', ordinary!.id)).status, 204);
      }
    },
  );
  await t.test(
    'later reads observe changed role permissions and lost management authority',
    async () => {
      await prisma.role.update({
        where: { id: privileged!.id },
        data: { permissions: ['VIEW_CHANNEL'] },
      });
      assert.equal(
        (await context(manager)).roles.find((role) => role.roleId === privileged!.id)!.canAssign,
        true,
      );
      await prisma.membershipRole.delete({
        where: {
          membershipId_roleId: { membershipId: memberships.get(manager)!, roleId: managerRole!.id },
        },
      });
      assert.ok((await context(manager)).roles.every((role) => !role.canAssign && !role.canRemove));
      await assertProblemDetails(await request(manager, recipient, 'PUT', ordinary!.id), {
        status: 403,
      });
      assert.equal((await snapshot()).outbox, 0);
    },
  );
});
