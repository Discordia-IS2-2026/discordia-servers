import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import type { BoostCharger } from '../../src/modules/boosts/boost-charger.js';
import { mediaUrl } from '../helpers/media.js';

test('server boosts against PostgreSQL (CA1-CA4)', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const poorId = randomUUID();
  const outsiderId = randomUUID();
  // Billing simulado: saldo por usuario e idempotencia por boostId.
  const balances = new Map([
    [memberId, 10_000],
    [ownerId, 10_000],
    [poorId, 40],
  ]);
  const charged = new Set<string>();
  const charger: BoostCharger = {
    async charge(userId, boostId) {
      if (charged.has(boostId)) return { status: 'charged', pricePoints: 100 };
      const balance = balances.get(userId) ?? 0;
      if (balance < 100)
        return { status: 'insufficient', pricePoints: 100, balance, missingPoints: 100 - balance };
      balances.set(userId, balance - 100);
      charged.add(boostId);
      return { status: 'charged', pricePoints: 100 };
    },
  };
  const app = createApp(prisma, {}, {}, {}, {}, {}, {}, { charger });
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.outboxEvent.deleteMany({
        where: { payload: { path: ['serverId'], equals: serverId } },
      });
      await prisma.server.deleteMany({ where: { id: serverId } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.create({
    data: {
      id: serverId,
      name: 'Boost fixture',
      ownerId,
      bannerUrl: mediaUrl('server_banner/38512070-2403-4fd5-accd-a429739b141d.webp'),
    },
  });
  await prisma.membership.createMany({
    data: [ownerId, memberId, poorId].map((userId) => ({ serverId, userId })),
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}/boosts`;
  const call = (method: string, userId: string, path = '') =>
    fetch(base + path, { method, headers: { 'x-user-id': userId } });
  type Summary = { boostCount: number; level: number; boostId: string; levelChanged: boolean };

  await t.test('CA1: boosting adds to the counter permanently', async () => {
    const response = await call('POST', memberId);
    assert.equal(response.status, 201);
    const body = (await response.json()) as Summary;
    assert.equal(body.boostCount, 1);
    const row = await prisma.serverBoost.findUniqueOrThrow({ where: { id: body.boostId } });
    assert.equal(row.status, 'ACTIVE');
    assert.equal(row.pricePoints, 100);
    assert.equal(balances.get(memberId), 9_900);
    const read = (await (await call('GET', ownerId)).json()) as Summary;
    assert.equal(read.boostCount, 1);
  });

  await t.test('CA2: insufficient points is 402 with the missing balance', async () => {
    const response = await call('POST', poorId);
    assert.equal(response.status, 402);
    assert.match(response.headers.get('content-type') ?? '', /application\/problem\+json/);
    const problem = (await response.json()) as Record<string, unknown>;
    assert.equal(problem.code, 'BOOST_INSUFFICIENT_POINTS');
    assert.equal(problem.missingPoints, 60);
    assert.equal(problem.balance, 40);
    assert.equal(problem.pricePoints, 100);
    assert.equal(await prisma.serverBoost.count({ where: { userId: poorId } }), 0);
  });

  await t.test('CA3: reaching 15 boosts unlocks level 2 and the custom banner', async () => {
    let last: Summary | undefined;
    for (let i = 0; i < 14; i++) last = (await (await call('POST', memberId)).json()) as Summary;
    assert.equal(last!.boostCount, 15);
    assert.equal(last!.level, 2);
    assert.equal(last!.levelChanged, true);
    const banner = await fetch(
      `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
        body: JSON.stringify({
          bannerUrl: mediaUrl('server_banner/da8eec0c-9adf-4ab2-aef8-c5791060c469.webp'),
        }),
      },
    );
    assert.equal(banner.status, 200);
  });

  await t.test('CA4: withdrawing drops the level and the banner, without refund', async () => {
    const own = await prisma.serverBoost.findFirstOrThrow({
      where: { serverId, userId: memberId, status: 'ACTIVE' },
    });
    assert.equal((await call('DELETE', ownerId, `/${own.id}`)).status, 403);
    const before = balances.get(memberId);
    const response = await call('DELETE', memberId, `/${own.id}`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as Summary;
    assert.equal(body.boostCount, 14);
    assert.equal(body.level, 1);
    assert.equal(body.levelChanged, true);
    assert.equal(balances.get(memberId), before);
    const server = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    assert.equal(server.bannerUrl, null);
    const events = await prisma.outboxEvent.findMany({
      where: { type: 'server.updated', payload: { path: ['serverId'], equals: serverId } },
    });
    assert.ok(events.some((event) => (event.payload as { bannerUrl: unknown }).bannerUrl === null));
    assert.equal((await call('DELETE', memberId, `/${own.id}`)).status, 404);
  });

  await t.test('outsiders, bad ids and methods keep the usual contract', async () => {
    assert.equal((await call('POST', outsiderId)).status, 403);
    assert.equal((await call('GET', outsiderId)).status, 403);
    assert.equal((await call('PUT', memberId)).status, 405);
    assert.equal((await call('DELETE', memberId, '/not-a-uuid')).status, 400);
    assert.equal((await fetch(base, { method: 'POST' })).status, 401);
  });
});
