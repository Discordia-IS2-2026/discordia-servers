import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { ALL_PERMISSIONS } from '../src/modules/roles/permissions.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('visible channel listing uses actor permissions without per-channel queries', async (t) => {
  const serverId = randomUUID(),
    ownerId = randomUUID(),
    memberId = randomUUID(),
    adminId = randomUUID();
  const outsider = randomUUID(),
    foreignServer = randomUUID(),
    lowId = randomUUID(),
    highId = randomUUID(),
    adminRole = randomUUID();
  let exists = true,
    suspendedAt: Date | null = null;
  let defaults = ['VIEW_CHANNEL', 'SEND_MESSAGES'];
  const roles = [
    { id: lowId, permissions: [], position: 0 },
    { id: highId, permissions: [], position: 1 },
    { id: adminRole, permissions: ['ADMINISTRATOR'], position: 2 },
  ];
  const assignments = new Map([
    [memberId, [lowId, highId]],
    [adminId, [adminRole]],
  ]);
  const channels = [
    'public',
    'read-only',
    'private',
    'voice',
    'higher-deny',
    'inherit',
    'higher-private',
  ].map((name, position) => ({
    id: randomUUID(),
    serverId,
    name,
    type: name === 'voice' ? 'VOICE' : 'TEXT',
    topic: name.includes('private') ? 'SECRET TOPIC' : null,
    categoryId: null,
    position,
    createdAt: new Date(),
    permissionsVersion: 99,
  }));
  const foreign = {
    ...channels[0],
    id: randomUUID(),
    serverId: foreignServer,
    name: 'FOREIGN SECRET',
  };
  const override = (index: number, roleId: string, allow: string[], deny: string[]) => ({
    channelId: channels[index].id,
    serverId,
    roleId,
    allow,
    deny,
    role: { position: roles.find((role) => role.id === roleId)!.position },
  });
  const overrides = [
    override(1, lowId, [], ['SEND_MESSAGES']),
    override(2, lowId, [], ['VIEW_CHANNEL']),
    override(3, lowId, [], ['VIEW_CHANNEL']),
    override(3, highId, ['VIEW_CHANNEL', 'CONNECT_VOICE'], []),
    override(4, lowId, ['SEND_MESSAGES'], []),
    override(4, highId, [], ['SEND_MESSAGES']),
    override(5, lowId, [], ['SEND_MESSAGES']),
    override(5, highId, ['VIEW_CHANNEL'], []),
    override(6, lowId, ['VIEW_CHANNEL'], []),
    override(6, highId, [], ['VIEW_CHANNEL']),
    { ...override(0, lowId, [], ['VIEW_CHANNEL']), channelId: foreign.id, serverId: foreignServer },
  ];
  let membershipReads = 0,
    channelReads = 0,
    overrideReads = 0;
  const tx = {
    memberTimeout: { findUnique: async () => null },
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        exists && where.id === serverId
          ? { id: serverId, ownerId, defaultPermissions: defaults, suspendedAt }
          : null,
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => {
        membershipReads++;
        const key = where.serverId_userId;
        const assigned = key.serverId === serverId ? assignments.get(key.userId) : undefined;
        return assigned
          ? {
              id: randomUUID(),
              roles: roles.filter((role) => assigned.includes(role.id)).map((role) => ({ role })),
            }
          : null;
      },
    },
    channel: {
      findMany: async ({ where }: { where: { serverId: string } }) => {
        channelReads++;
        return [...channels, foreign].filter((channel) => channel.serverId === where.serverId);
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        channels.find((channel) => channel.id === where.id) ?? null,
    },
    channelRolePermission: {
      findMany: async ({
        where,
      }: {
        where: { serverId: string; channelId?: string; roleId: { in: string[] } };
      }) => {
        overrideReads++;
        return overrides.filter(
          (row) =>
            row.serverId === where.serverId &&
            (!where.channelId || row.channelId === where.channelId) &&
            where.roleId.in.includes(row.roleId),
        );
      },
    },
  };
  const db = {
    $transaction: async (work: (value: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const url = `${base}/servers/${serverId}/channels`;
  const list = (actor: string, query = '') =>
    fetch(url + query, { headers: { 'x-user-id': actor } });

  await t.test('one membership read, one channel list and one grouped override read', async () => {
    const response = await list(memberId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const rows = await response.json();
    assert.deepEqual(
      rows.map((row: { name: string }) => row.name),
      ['public', 'read-only', 'voice', 'higher-deny', 'inherit'],
    );
    assert.equal(membershipReads, 1);
    assert.equal(channelReads, 1);
    assert.equal(overrideReads, 1);
    assert.ok(rows[0].effectivePermissions.includes('SEND_MESSAGES'));
    for (const index of [1, 3, 4])
      assert.ok(!rows[index].effectivePermissions.includes('SEND_MESSAGES'));
    assert.ok(rows[2].effectivePermissions.includes('CONNECT_VOICE'));
    const json = JSON.stringify(rows);
    for (const secret of [
      'SECRET TOPIC',
      'FOREIGN SECRET',
      'permissionsVersion',
      channels[2].id,
      channels[6].id,
    ]) {
      assert.ok(!json.includes(secret));
    }
    for (const channel of channels) {
      const result = await fetch(
        `${base}/internal/channels/${channel.id}/membership?userId=${memberId}`,
      );
      const access = await result.json();
      const listed = rows.find((row: { id: string }) => row.id === channel.id);
      assert.equal(Boolean(listed), access.allowed);
      if (listed) assert.deepEqual(listed.effectivePermissions, access.permissions);
    }
  });

  await t.test(
    'owner without membership and administrator bypass overrides without querying them',
    async () => {
      for (const actor of [ownerId, adminId]) {
        overrideReads = 0;
        const response = await list(actor);
        const rows = await response.json();
        assert.equal(rows.length, channels.length);
        assert.equal(overrideReads, 0);
        for (const row of rows) assert.deepEqual(row.effectivePermissions, [...ALL_PERMISSIONS]);
      }
    },
  );

  await t.test('defaults apply to real members without roles, but never to outsiders', async () => {
    const noRoles = randomUUID();
    assignments.set(noRoles, []);
    defaults = ['VIEW_CHANNEL'];
    const rows = await (await list(noRoles)).json();
    assert.equal(rows.length, channels.length);
    assert.ok(
      rows.every(
        (row: { effectivePermissions: string[] }) =>
          !row.effectivePermissions.includes('SEND_MESSAGES'),
      ),
    );
    defaults = [];
    assert.deepEqual(await (await list(noRoles)).json(), []);
    defaults = ['VIEW_CHANNEL', 'SEND_MESSAGES'];
    assert.equal((await list(outsider)).status, 403);
  });

  await t.test('MANAGE_ROLES grants no channel visibility bypass', async () => {
    const manager = randomUUID(),
      roleId = randomUUID();
    roles.push({ id: roleId, permissions: ['MANAGE_ROLES'], position: 3 });
    assignments.set(manager, [lowId, highId, roleId]);
    const rows = await (await list(manager)).json();
    assert.equal(rows.length, 5);
    assert.ok(
      rows.every((row: { effectivePermissions: string[] }) =>
        row.effectivePermissions.includes('MANAGE_ROLES'),
      ),
    );
    assert.ok(!rows.some((row: { id: string }) => row.id === channels[2].id));
  });

  await t.test('an arbitrary query userId cannot select owner permissions', async () => {
    const rows = await (await list(memberId, `?userId=${ownerId}`)).json();
    assert.ok(!rows.some((row: { id: string }) => row.id === channels[2].id));
  });

  await t.test(
    'missing identity/server and suspension preserve Problem Details semantics',
    async () => {
      assert.equal((await fetch(url)).status, 401);
      assert.equal(
        (
          await fetch(`${base}/servers/${foreignServer}/channels`, {
            headers: { 'x-user-id': memberId },
          })
        ).status,
        404,
      );
      suspendedAt = new Date();
      assert.equal((await list(ownerId)).status, 403);
      suspendedAt = null;
      exists = false;
      assert.equal((await list(memberId)).status, 404);
    },
  );
});
