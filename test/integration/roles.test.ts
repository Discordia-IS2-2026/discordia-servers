import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('role creation against PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const otherServerId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.server.deleteMany({ where: { id: { in: [serverId, otherServerId] } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      { id: serverId, ownerId, name: 'Roles fixture' },
      { id: otherServerId, ownerId, name: 'Other roles fixture' },
    ],
  });
  await prisma.membership.create({ data: { serverId, userId: memberId } });
  await prisma.role.create({ data: { serverId: otherServerId, name: 'Foreign', position: 99 } });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/roles`;
  const request = (name: string, userId = ownerId, target = path) =>
    fetch(base + target, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': userId },
      body: JSON.stringify({ name }),
    });
  const create = async (name: string) => {
    const response = await request(name);
    assert.equal(response.status, 201);
    return response.json();
  };
  await t.test('persists empty permissions and server-local positions', async () => {
    const first = await create(' Moderadores ');
    assert.equal(first.name, 'Moderadores');
    assert.equal(first.position, 0);
    assert.deepEqual(first.permissions, []);
    const row = await prisma.role.findUniqueOrThrow({ where: { id: first.id } });
    assert.deepEqual(first, {
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
    await prisma.role.create({ data: { serverId, name: 'Existing', position: 7 } });
    assert.equal((await create('Next')).position, 8);
    assert.equal(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['serverId'], equals: serverId } },
      }),
      0,
    );
  });
  await t.test('denied member and missing server do not write', async () => {
    const count = await prisma.role.count({ where: { serverId } });
    await assertProblemDetails(await request('Denied', memberId), { status: 403 });
    await assertProblemDetails(
      await request('Missing', ownerId, `/servers/${randomUUID()}/roles`),
      { status: 404 },
    );
    assert.equal(await prisma.role.count({ where: { serverId } }), count);
  });
  await t.test('concurrent creations append distinct positions', async () => {
    const roles = await Promise.all(['Concurrent A', 'Concurrent B'].map(create));
    assert.deepEqual(
      roles.map((role: { position: number }) => role.position).sort((a, b) => a - b),
      [9, 10],
    );
    const rows = await prisma.role.findMany({
      where: { id: { in: roles.map((role: { id: string }) => role.id) } },
      orderBy: { position: 'asc' },
    });
    assert.deepEqual(
      rows.map((row) => row.position),
      [9, 10],
    );
  });
  await t.test('server deletion cascades its roles', async () => {
    await prisma.server.delete({ where: { id: serverId } });
    assert.equal(await prisma.role.count({ where: { serverId } }), 0);
    assert.equal(await prisma.role.count({ where: { serverId: otherServerId } }), 1);
  });
});
