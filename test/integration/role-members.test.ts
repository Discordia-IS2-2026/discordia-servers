import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';
import { assertProblemDetails } from '../helpers/problem-details.js';
import type { ListRoleMembersResponseDto } from '../../src/modules/roles/dtos/list-role-members.dto.js';

test('role member listing uses real direct assignments, authorized reads and stable keyset pagination', async (t) => {
  const db = await createIsolatedPrisma(t);
  const ownerId = randomUUID();
  const server = await db.server.create({ data: { name: 'Role audit', ownerId } });
  const other = await db.server.create({ data: { name: 'Other server', ownerId: randomUUID() } });
  const roles = await Promise.all(
    [
      ['Administrator', ['ADMINISTRATOR']],
      ['Manager', ['MANAGE_ROLES']],
      ['Same effective permissions', ['VIEW_CHANNEL']],
      ['Extra', []],
      ['Audited', ['VIEW_CHANNEL']],
      ['Empty', []],
    ].map(([name, permissions], position) =>
      db.role.create({
        data: {
          serverId: server.id,
          name: name as string,
          permissions: permissions as string[],
          position,
        },
      }),
    ),
  );
  const foreignRole = await db.role.create({
    data: {
      serverId: other.id,
      name: 'Foreign admin',
      position: 0,
      permissions: ['ADMINISTRATOR'],
    },
  });
  const joinedAt = new Date('2026-01-01T00:00:00.000Z');
  const members = await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      db.membership.create({
        data: {
          serverId: server.id,
          userId: randomUUID(),
          joinedAt: new Date(joinedAt.getTime() + (index === 5 ? 1 : 0)),
        },
      }),
    ),
  );
  const foreignMember = await db.membership.create({
    data: { serverId: other.id, userId: randomUUID() },
  });
  await db.membershipRole.createMany({
    data: [
      { membershipId: members[0].id, roleId: roles[0].id },
      { membershipId: members[1].id, roleId: roles[1].id },
      { membershipId: members[2].id, roleId: roles[2].id },
      ...members.slice(3).map((m) => ({ membershipId: m.id, roleId: roles[4].id })),
      { membershipId: members[3].id, roleId: roles[3].id },
      { membershipId: foreignMember.id, roleId: foreignRole.id },
      // Legacy schema permits a cross-server relation; the read must still not leak it.
      { membershipId: foreignMember.id, roleId: roles[4].id },
    ],
  });
  const app = createApp(db).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = (roleId = roles[4].id, serverId = server.id) =>
    `/servers/${serverId}/roles/${roleId}/members`;
  const request = (userId = ownerId, target = path()) =>
    fetch(base + target, { headers: { 'x-user-id': userId } });
  const assignmentsBefore = await db.membershipRole.findMany({
    orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
  });
  const membershipsBefore = await db.membership.findMany({ orderBy: { id: 'asc' } });
  const rolesBefore = await db.role.findMany({ orderBy: { id: 'asc' } });

  await t.test(
    'owner, ADMINISTRATOR and MANAGE_ROLES audit even higher/out-of-scope roles',
    async () => {
      for (const userId of [ownerId, members[0].userId, members[1].userId]) {
        const response = await request(userId);
        assert.equal(response.status, 200);
        const body = (await response.json()) as ListRoleMembersResponseDto;
        assert.equal(body.total, 3);
        assert.equal(body.data.length, 3);
        assert.equal(body.nextCursor, null);
        assert(
          !body.data.some(
            (m) => m.membershipId === members[2].id || m.membershipId === foreignMember.id,
          ),
        );
        assert.deepEqual(Object.keys(body.data[0]).sort(), ['joinedAt', 'membershipId', 'userId']);
      }
    },
  );
  await t.test(
    'ordinary members and outsiders cannot audit; missing/cross-server roles are not empty lists',
    async () => {
      for (const userId of [members[2].userId, foreignMember.userId, randomUUID()])
        await assertProblemDetails(await request(userId), { status: 403 });
      for (const roleId of [randomUUID(), foreignRole.id])
        await assertProblemDetails(await request(ownerId, path(roleId)), {
          status: 404,
          detail: 'role not found',
        });
      await assertProblemDetails(await request(ownerId, path(roles[4].id, randomUUID())), {
        status: 404,
        detail: 'server not found',
      });
      const empty = await request(ownerId, path(roles[5].id));
      assert.equal(empty.status, 200);
      assert.deepEqual(await empty.json(), { data: [], nextCursor: null, total: 0 });
    },
  );
  let firstCursor: string;
  await t.test(
    'pages all direct assignments exactly once, with tied timestamps and total independent of cursor',
    async () => {
      const expected = members
        .slice(3)
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id));
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const response = await request(
          ownerId,
          path() + '?limit=1' + (cursor ? `&cursor=${cursor}` : ''),
        );
        assert.equal(response.status, 200);
        const page = (await response.json()) as ListRoleMembersResponseDto;
        assert.equal(page.total, 3);
        assert.equal(page.data.length, 1);
        ids.push(page.data[0].membershipId);
        if (ids.length === 1) firstCursor = page.nextCursor!;
        cursor = page.nextCursor;
        assert(ids.length <= 3);
      } while (cursor);
      assert.deepEqual(
        ids,
        expected.map((m) => m.id),
      );
    },
  );
  await t.test('reads do not alter assignments, memberships, roles or outbox', async () => {
    assert.deepEqual(
      await db.membershipRole.findMany({ orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }] }),
      assignmentsBefore,
    );
    assert.deepEqual(await db.membership.findMany({ orderBy: { id: 'asc' } }), membershipsBefore);
    assert.deepEqual(await db.role.findMany({ orderBy: { id: 'asc' } }), rolesBefore);
    assert.equal(await db.outboxEvent.count(), 0);
  });
  await t.test(
    'later requests see committed removals; cursor does not require the original assignment',
    async () => {
      const first = members
        .slice(3)
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id))[0];
      await db.membershipRole.delete({
        where: { membershipId_roleId: { membershipId: first.id, roleId: roles[4].id } },
      });
      const response = await request(ownerId, path() + `?cursor=${firstCursor}&limit=100`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as ListRoleMembersResponseDto;
      assert.equal(body.total, 2);
      assert.equal(body.data.length, 2);
      assert.equal(body.nextCursor, null);
    },
  );
});
