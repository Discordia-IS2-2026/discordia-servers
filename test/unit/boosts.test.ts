import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { HttpError } from '../../src/http/errors.js';
import { benefitsForBoosts, boostLevelFor } from '../../src/modules/boosts/boost-levels.js';
import {
  HttpBoostCharger,
  type BoostCharge,
  type BoostCharger,
} from '../../src/modules/boosts/boost-charger.js';
import type { BoostsRepository } from '../../src/modules/boosts/boosts.repository.js';
import { BoostsService } from '../../src/modules/boosts/boosts.service.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';

type Boost = {
  id: string;
  serverId: string;
  userId: string;
  status: 'PENDING' | 'ACTIVE' | 'WITHDRAWN';
  pricePoints: number | null;
  createdAt: Date;
  activatedAt: Date | null;
};

const serverId = randomUUID();
const ownerId = randomUUID();
const memberId = randomUUID();
const outsiderId = randomUUID();

/** Repositorio en memoria con la misma semántica que el de Prisma. */
const fixture = (options: { balance?: number; price?: number; bannerUrl?: string | null } = {}) => {
  const price = options.price ?? 100;
  const balances = new Map<string, number>([
    [ownerId, options.balance ?? 10_000],
    [memberId, options.balance ?? 10_000],
  ]);
  const charged = new Map<string, number>();
  const boosts: Boost[] = [];
  const events: DomainEvent[] = [];
  const server = {
    id: serverId,
    name: 'Server',
    iconUrl: null,
    bannerUrl: options.bannerUrl ?? null,
    ownerId,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    suspendedAt: null as Date | null,
  };
  let billingDown = false;
  const chargeCalls: string[] = [];
  const charger: BoostCharger = {
    async charge(userId, boostId): Promise<BoostCharge> {
      chargeCalls.push(boostId);
      if (billingDown) throw new HttpError(503, 'billing down');
      if (charged.has(boostId)) return { status: 'charged', pricePoints: charged.get(boostId)! };
      const balance = balances.get(userId) ?? 0;
      if (balance < price)
        return {
          status: 'insufficient',
          pricePoints: price,
          balance,
          missingPoints: price - balance,
        };
      balances.set(userId, balance - price);
      charged.set(boostId, price);
      return { status: 'charged', pricePoints: price };
    },
  };
  const tx = {
    findServer: async (id: string) => (id === serverId ? { ...server } : null),
    isMember: async (_id: string, userId: string) => userId === memberId,
    countActive: async () => boosts.filter((boost) => boost.status === 'ACTIVE').length,
    createPending: async (sid: string, userId: string) => {
      const boost: Boost = {
        id: randomUUID(),
        serverId: sid,
        userId,
        status: 'PENDING',
        pricePoints: null,
        createdAt: new Date(),
        activatedAt: null,
      };
      boosts.push(boost);
      return { id: boost.id };
    },
    findPendingOf: async (userId: string) =>
      boosts.filter((boost) => boost.userId === userId && boost.status === 'PENDING'),
    activate: async (id: string, pricePoints: number) => {
      const boost = boosts.find((item) => item.id === id && item.status === 'PENDING');
      if (!boost) return false;
      Object.assign(boost, { status: 'ACTIVE', pricePoints, activatedAt: new Date() });
      return true;
    },
    discardPending: async (id: string) => {
      const index = boosts.findIndex((item) => item.id === id && item.status === 'PENDING');
      if (index >= 0) boosts.splice(index, 1);
    },
    findBoost: async (_sid: string, id: string) => boosts.find((boost) => boost.id === id) ?? null,
    withdraw: async (id: string) => {
      const boost = boosts.find((item) => item.id === id && item.status === 'ACTIVE');
      if (!boost) return false;
      boost.status = 'WITHDRAWN';
      return true;
    },
    listActiveOf: async (_sid: string, userId: string) =>
      boosts.filter((boost) => boost.userId === userId && boost.status === 'ACTIVE'),
    clearBanner: async () => {
      server.bannerUrl = null;
      server.updatedAt = new Date(1000);
      return { ...server };
    },
  };
  const outbox = {
    append: async (received: readonly DomainEvent[]) => void events.push(...received),
  };
  const repository = {
    transaction: async <T>(work: (r: typeof tx, o: typeof outbox) => Promise<T>) =>
      work(tx, outbox),
  } as unknown as BoostsRepository;
  return {
    service: new BoostsService(repository, charger),
    boosts,
    balances,
    events,
    server,
    chargeCalls,
    setBillingDown: (value: boolean) => (billingDown = value),
    /** Siembra boosts ACTIVE de otros miembros para llegar cerca de un umbral. */
    seed: (count: number) => {
      for (let i = 0; i < count; i++)
        boosts.push({
          id: randomUUID(),
          serverId,
          userId: randomUUID(),
          status: 'ACTIVE',
          pricePoints: price,
          createdAt: new Date(),
          activatedAt: new Date(),
        });
    },
  };
};

test('levels: 5, 15 and 30 boosts unlock levels 1, 2 and 3', () => {
  assert.deepEqual([0, 4, 5, 14, 15, 29, 30, 100].map(boostLevelFor), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual(benefitsForBoosts(0), { emojiCapacity: 50, customBanner: false });
  assert.deepEqual(benefitsForBoosts(5), { emojiCapacity: 100, customBanner: false });
  assert.deepEqual(benefitsForBoosts(15), { emojiCapacity: 150, customBanner: true });
  assert.deepEqual(benefitsForBoosts(30), { emojiCapacity: 250, customBanner: true });
});

test('CA1: a member with enough points boosts; points are debited and the counter grows', async () => {
  const f = fixture({ balance: 250 });
  const result = await f.service.boost(serverId, memberId);
  assert.equal(result.boostCount, 1);
  assert.equal(result.level, 0);
  assert.equal(result.levelChanged, false);
  assert.deepEqual(result.nextLevel, {
    level: 1,
    requiredBoosts: 5,
    benefits: { emojiCapacity: 100, customBanner: false },
    missingBoosts: 4,
  });
  assert.equal(result.myBoosts.length, 1);
  assert.equal(result.myBoosts[0]!.id, result.boostId);
  assert.equal(result.myBoosts[0]!.pricePoints, 100);
  assert.equal(f.balances.get(memberId), 150);
  // El owner también puede boostear su servidor.
  assert.equal((await f.service.boost(serverId, ownerId)).boostCount, 2);
});

test('CA2: without enough points the boost is rejected with the missing balance', async () => {
  const f = fixture({ balance: 30 });
  await assert.rejects(f.service.boost(serverId, memberId), (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 402);
    assert.equal(error.code, 'BOOST_INSUFFICIENT_POINTS');
    assert.deepEqual(error.extensions, { pricePoints: 100, balance: 30, missingPoints: 70 });
    assert.match(error.detail, /70 more points/);
    return true;
  });
  assert.equal(f.boosts.length, 0);
  assert.equal(f.balances.get(memberId), 30);
  assert.equal((await f.service.get(serverId, memberId)).boostCount, 0);
});

test('CA3: the boost that reaches 5, 15 or 30 raises the level and its benefits', async () => {
  const f = fixture();
  f.seed(4);
  const level1 = await f.service.boost(serverId, memberId);
  assert.equal(level1.boostCount, 5);
  assert.equal(level1.level, 1);
  assert.equal(level1.levelChanged, true);
  assert.deepEqual(level1.benefits, { emojiCapacity: 100, customBanner: false });

  f.seed(9);
  const level2 = await f.service.boost(serverId, memberId);
  assert.equal(level2.level, 2);
  assert.equal(level2.levelChanged, true);
  assert.equal(level2.benefits.customBanner, true);

  f.seed(14);
  const level3 = await f.service.boost(serverId, memberId);
  assert.equal(level3.boostCount, 30);
  assert.equal(level3.level, 3);
  assert.equal(level3.nextLevel, null);
  assert.equal((await f.service.boost(serverId, memberId)).levelChanged, false);
});

test('CA4: withdrawing an own boost lowers the counter, refunds nothing and can drop the level', async () => {
  const f = fixture({
    bannerUrl: 'http://media/server_banner/d4e9be9a-7725-4af2-a11e-412d84d8f9a6.png',
  });
  f.seed(14);
  const { boostId } = await f.service.boost(serverId, memberId);
  assert.equal(f.balances.get(memberId), 9_900);

  const result = await f.service.withdraw(serverId, memberId, boostId);
  assert.equal(result.boostCount, 14);
  assert.equal(result.level, 1);
  assert.equal(result.levelChanged, true);
  assert.equal(result.benefits.customBanner, false);
  assert.deepEqual(result.myBoosts, []);
  assert.equal(f.balances.get(memberId), 9_900, 'no refund');
  // Sin nivel 2 el banner personalizado se quita y se avisa como server.updated.
  assert.equal(f.server.bannerUrl, null);
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0]!.type, 'server.updated');
  assert.deepEqual(f.events[0]!.payload.changedFields, ['bannerUrl']);

  await assert.rejects(f.service.withdraw(serverId, memberId, boostId), { status: 404 });
});

test('CA4: nobody can withdraw a boost that is not theirs', async () => {
  const f = fixture();
  const { boostId } = await f.service.boost(serverId, memberId);
  await assert.rejects(f.service.withdraw(serverId, ownerId, boostId), { status: 403 });
  await assert.rejects(f.service.withdraw(serverId, memberId, randomUUID()), { status: 404 });
  assert.equal((await f.service.get(serverId, memberId)).boostCount, 1);
});

test('only members boost or see boosts; suspended or missing servers are rejected', async () => {
  const f = fixture();
  await assert.rejects(f.service.boost(serverId, outsiderId), { status: 403 });
  await assert.rejects(f.service.get(serverId, outsiderId), { status: 403 });
  await assert.rejects(f.service.boost(randomUUID(), memberId), { status: 404 });
  f.server.suspendedAt = new Date();
  await assert.rejects(f.service.boost(serverId, memberId), { status: 403 });
  assert.equal(f.chargeCalls.length, 0);
});

test('a charge that fails stays pending and is settled (once) on the next visit', async () => {
  const f = fixture({ balance: 250 });
  f.setBillingDown(true);
  await assert.rejects(f.service.boost(serverId, memberId), { status: 503 });
  assert.equal(f.boosts[0]!.status, 'PENDING');
  // Mientras billing no responde, el boost pendiente no cuenta pero la lectura funciona.
  assert.equal((await f.service.get(serverId, memberId)).boostCount, 0);
  f.setBillingDown(false);
  const summary = await f.service.get(serverId, memberId);
  assert.equal(summary.boostCount, 1);
  assert.equal(f.balances.get(memberId), 150);
  // Repetir no vuelve a cobrar: billing reconoce el mismo boostId.
  assert.equal((await f.service.get(serverId, memberId)).boostCount, 1);
  assert.equal(f.balances.get(memberId), 150);
});

const response = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('HttpBoostCharger talks to billing /internal/boosts/charges', async () => {
  const boostId = randomUUID();
  const userId = randomUUID();
  const calls: { url: string; init: RequestInit }[] = [];
  let next = response(201, { data: { boostId, pricePoints: '100', balanceAfter: '50' } });
  const charger = new HttpBoostCharger('http://billing', 'secret', async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return next;
  });
  assert.deepEqual(await charger.charge(userId, boostId), { status: 'charged', pricePoints: 100 });
  assert.equal(calls[0]!.url, 'http://billing/internal/boosts/charges');
  assert.equal(calls[0]!.init.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { userId, boostId });
  assert.equal((calls[0]!.init.headers as Record<string, string>)['x-internal-token'], 'secret');

  next = response(409, {
    code: 'BOOST_INSUFFICIENT_POINTS',
    pricePoints: '100',
    balance: '30',
    missingPoints: '70',
  });
  assert.deepEqual(await charger.charge(userId, boostId), {
    status: 'insufficient',
    pricePoints: 100,
    balance: 30,
    missingPoints: 70,
  });

  for (const bad of [
    response(500, {}),
    response(409, { code: 'BOOST_CHARGE_CONFLICT' }),
    response(201, { data: { boostId: randomUUID(), pricePoints: '100' } }),
    response(201, { data: { boostId, pricePoints: 'x' } }),
  ]) {
    next = bad;
    await assert.rejects(charger.charge(userId, boostId), { status: 503 });
  }
  const offline = new HttpBoostCharger('http://billing', undefined, async () => {
    throw new Error('ECONNREFUSED');
  });
  await assert.rejects(offline.charge(userId, boostId), { status: 503 });
});
