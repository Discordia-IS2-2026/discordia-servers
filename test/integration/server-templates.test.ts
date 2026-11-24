import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import {
  SERVER_TEMPLATE_IDS,
  SERVER_TEMPLATES,
} from '../../src/modules/servers/servers.templates.js';

test('server creation from templates against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const serverIds: string[] = [];
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      if (serverIds.length) {
        await prisma.outboxEvent.deleteMany({
          where: { OR: serverIds.map((id) => ({ payload: { path: ['serverId'], equals: id } })) },
        });
        await prisma.channel.deleteMany({ where: { serverId: { in: serverIds } } });
        await prisma.category.deleteMany({ where: { serverId: { in: serverIds } } });
        await prisma.server.deleteMany({ where: { id: { in: serverIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (body: unknown) =>
    fetch(`${baseUrl}/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
      body: JSON.stringify(body),
    });

  for (const templateId of SERVER_TEMPLATE_IDS) {
    await t.test(`creates the "${templateId}" structure`, async () => {
      const response = await request({ name: `Template ${templateId}`, template: templateId });
      const body = await response.json();
      assert.equal(response.status, 201, JSON.stringify(body));
      serverIds.push(body.id);

      const template = SERVER_TEMPLATES[templateId];
      const categories = await prisma.category.findMany({
        where: { serverId: body.id },
        orderBy: { position: 'asc' },
        include: { channels: { orderBy: { position: 'asc' } } },
      });
      assert.deepEqual(
        categories.map((category) => ({
          name: category.name,
          position: category.position,
          channels: category.channels.map(({ name, type, position }) => ({ name, type, position })),
        })),
        template.categories.map((category, position) => ({
          name: category.name,
          position,
          channels: category.channels.map((channel, index) => ({ ...channel, position: index })),
        })),
      );
      const uncategorized = await prisma.channel.findMany({
        where: { serverId: body.id, categoryId: null },
        orderBy: { position: 'asc' },
      });
      assert.deepEqual(
        uncategorized.map(({ name, type, position }) => ({ name, type, position })),
        template.uncategorized.map((channel, position) => ({ ...channel, position })),
      );

      // Mismos eventos iniciales que sin plantilla.
      const events = await prisma.outboxEvent.findMany({
        where: { payload: { path: ['serverId'], equals: body.id } },
        orderBy: { type: 'asc' },
      });
      assert.deepEqual(
        events.map((event) => event.type),
        ['membership.added', 'server.created'],
      );
    });
  }

  await t.test('the template channels are visible through the channels API', async () => {
    const response = await request({ name: 'Visible template', template: 'friends' });
    const body = await response.json();
    serverIds.push(body.id);
    const channels = await fetch(`${baseUrl}/servers/${body.id}/channels`, {
      headers: { 'x-user-id': ownerId },
    });
    assert.equal(channels.status, 200);
    const list = (await channels.json()) as Array<{ name: string; categoryId: string | null }>;
    assert.deepEqual(list.map((channel) => channel.name).sort(), [
      'Sala de estar',
      'Streaming',
      'general',
      'juegos',
      'música',
    ]);
    assert.ok(list.every((channel) => channel.categoryId !== null));
  });

  await t.test('an unknown template creates nothing', async () => {
    const before = await prisma.server.count({ where: { ownerId } });
    const response = await request({ name: 'Nope', template: 'gamer' });
    assert.equal(response.status, 400);
    assert.equal(await prisma.server.count({ where: { ownerId } }), before);
  });
});
