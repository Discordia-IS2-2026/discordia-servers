import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createApp } from '../src/app.js';
import { assertProblemDetails } from './helpers/problem-details.js';

type Role = { position: number; permissions: string[] };
type OutboxRow = {
  id: string;
  type: string;
  payload: { serverId: string; userId: string; until?: string | null };
  occurredAt: Date;
  attempts: number;
  nextRetryAt: Date | null;
};

const fixture = () => {
  const serverId = randomUUID();
  const owner = randomUUID();
  const admin = randomUUID();
  const peerAdmin = randomUUID();
  const lowAdmin = randomUUID();
  const manager = randomUUID();
  const regular = randomUUID();
  const target = randomUUID();
  const equal = randomUUID();
  const higher = randomUUID();
  const outsider = randomUUID();
  const roles: Record<string, Role[]> = {
    [owner]: [],
    [admin]: [{ position: 3, permissions: ['ADMINISTRATOR'] }],
    [peerAdmin]: [{ position: 3, permissions: ['ADMINISTRATOR'] }],
    [lowAdmin]: [{ position: 1, permissions: ['ADMINISTRATOR'] }],
    [manager]: [{ position: 2, permissions: ['MANAGE_ROLES'] }],
    [regular]: [{ position: 0, permissions: ['SEND_MESSAGES'] }],
    [target]: [{ position: 0, permissions: ['SEND_MESSAGES'] }],
    [equal]: [{ position: 3, permissions: ['SEND_MESSAGES'] }],
    [higher]: [{ position: 4, permissions: ['SEND_MESSAGES'] }],
  };
  const members = new Map(
    Object.keys(roles).map((userId) => [userId, { id: randomUUID(), serverId, userId }]),
  );
  const timeouts = new Map<string, { until: Date; moderatorId: string; reason: string | null }>();
  const outbox: OutboxRow[] = [];
  const moderationActions: Record<string, unknown>[] = [];
  const tx = {
    userModerationAction: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        moderationActions.push(data);
        return data;
      },
    },
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { id: serverId, ownerId: owner, suspendedAt: null } : null,
    },
    membership: {
      findFirst: async ({ where }: { where: { id: string; serverId: string } }) =>
        [...members.values()].find((m) => m.id === where.id && m.serverId === where.serverId) ??
        null,
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => {
        const { userId } = where.serverId_userId;
        if (!members.has(userId)) return null;
        return { roles: (roles[userId] ?? []).map((role) => ({ role })) };
      },
    },
    memberTimeout: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => timeouts.get(where.serverId_userId.userId) ?? null,
      upsert: async ({
        where,
        create,
      }: {
        where: { serverId_userId: { userId: string } };
        create: { until: Date; moderatorId: string; reason: string | null };
      }) => {
        timeouts.set(where.serverId_userId.userId, create);
        return { until: create.until };
      },
      deleteMany: async ({ where }: { where: { userId: string } }) => ({
        count: timeouts.delete(where.userId) ? 1 : 0,
      }),
    },
    outboxEvent: {
      createMany: async ({ data }: { data: OutboxRow[] }) => {
        outbox.push(...data);
        return { count: data.length };
      },
      create: async ({ data }: { data: OutboxRow }) => {
        outbox.push(data);
        return data;
      },
    },
  };
  const db = {
    // Lecturas sin transacción (GET members/me/timeout) usan los mismos fakes.
    ...tx,
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      return work(tx);
    },
  } as unknown as PrismaClient;
  return {
    serverId,
    users: { owner, admin, peerAdmin, lowAdmin, manager, regular, target, equal, higher, outsider },
    members,
    timeouts,
    moderationActions,
    outbox,
    db,
  };
};

const listen = async (t: test.TestContext, db: PrismaClient) => {
  const app = createApp(db);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  return `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
};

test('PUT/DELETE member timeout HTTP contract', async (t) => {
  const f = fixture();
  const base = await listen(t, f.db);
  const membershipOf = (userId: string) => f.members.get(userId)!.id;
  const put = (actor: string | null, membershipId: string, body: unknown, sid = f.serverId) =>
    fetch(`${base}/servers/${sid}/members/${membershipId}/timeout`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        ...(actor ? { 'x-user-id': actor } : {}),
      },
      body: JSON.stringify(body),
    });
  const del = (actor: string, membershipId: string) =>
    fetch(`${base}/servers/${f.serverId}/members/${membershipId}/timeout`, {
      method: 'DELETE',
      headers: { 'x-user-id': actor },
    });
  const { users } = f;

  await t.test(
    'valid durations set until = now + duration and return { userId, until }',
    async () => {
      for (const durationSeconds of [60, 300, 600, 3600, 86400, 604800]) {
        const before = Date.now();
        const response = await put(users.admin, membershipOf(users.target), { durationSeconds });
        assert.equal(response.status, 200);
        const body = (await response.json()) as { userId: string; until: string };
        assert.deepEqual(Object.keys(body).sort(), ['until', 'userId']);
        assert.equal(body.userId, users.target);
        const until = Date.parse(body.until);
        assert.ok(until >= before + durationSeconds * 1000);
        assert.ok(until <= Date.now() + durationSeconds * 1000);
        // Upsert: aislar de nuevo reemplaza until (una sola fila por usuario).
        assert.equal(f.timeouts.size, 1);
        assert.equal(f.timeouts.get(users.target)!.until.toISOString(), body.until);
      }
    },
  );

  await t.test('invalid durations and bodies return 400 without changes', async () => {
    f.timeouts.clear();
    f.outbox.length = 0;
    for (const body of [
      {},
      { durationSeconds: 0 },
      { durationSeconds: 61 },
      { durationSeconds: -60 },
      { durationSeconds: 60.5 },
      { durationSeconds: '60' },
      { durationSeconds: 2419200 },
      { durationSeconds: 60, extra: true },
      { durationSeconds: 60, reason: 42 },
      { durationSeconds: 60, reason: 'x'.repeat(513) },
      [],
    ]) {
      const response = await put(users.admin, membershipOf(users.target), body);
      assert.equal(response.status, 400, JSON.stringify(body));
      await assertProblemDetails(response, { status: 400 });
    }
    assert.equal(f.timeouts.size, 0);
    assert.equal(f.outbox.length, 0);
  });

  await t.test('reason is optional, trimmed and stored', async () => {
    assert.equal(
      (
        await put(users.admin, membershipOf(users.target), {
          durationSeconds: 60,
          reason: '  spam  ',
        })
      ).status,
      200,
    );
    assert.equal(f.timeouts.get(users.target)!.reason, 'spam');
    assert.equal(f.timeouts.get(users.target)!.moderatorId, users.admin);
    assert.equal(
      (await put(users.admin, membershipOf(users.target), { durationSeconds: 60, reason: ' ' }))
        .status,
      200,
    );
    assert.equal(f.timeouts.get(users.target)!.reason, null);
  });

  await t.test('policy: same moderation rules as kick, plus self/owner/ADMINISTRATOR', async () => {
    f.timeouts.clear();
    f.outbox.length = 0;
    for (const [label, actor, targetId, status, code] of [
      ['regular member', users.regular, users.target, 403, undefined],
      ['MANAGE_ROLES is not moderation', users.manager, users.target, 403, undefined],
      ['outsider', users.outsider, users.target, 403, undefined],
      ['equal role position', users.admin, users.equal, 403, undefined],
      ['higher role position', users.admin, users.higher, 403, undefined],
      ['self', users.admin, users.admin, 400, undefined],
      ['owner', users.admin, users.owner, 409, 'OWNER_CANNOT_BE_TIMED_OUT'],
      [
        'peer ADMINISTRATOR',
        users.admin,
        users.peerAdmin,
        409,
        'ADMINISTRATOR_CANNOT_BE_TIMED_OUT',
      ],
      [
        'lower ADMINISTRATOR, even for the owner',
        users.owner,
        users.lowAdmin,
        409,
        'ADMINISTRATOR_CANNOT_BE_TIMED_OUT',
      ],
    ] as const) {
      const response = await put(actor, membershipOf(targetId), { durationSeconds: 60 });
      assert.equal(response.status, status, label);
      await assertProblemDetails(response, { status, ...(code ? { code } : {}) });
    }
    assert.equal(f.timeouts.size, 0);
    assert.equal(f.outbox.length, 0);

    assert.equal(
      (await put(users.owner, membershipOf(users.higher), { durationSeconds: 60 })).status,
      200,
    );
    assert.equal(
      (await put(users.admin, membershipOf(users.target), { durationSeconds: 60 })).status,
      200,
    );
  });

  await t.test(
    'missing server/membership return 404 and errors are never 401 for members',
    async () => {
      assert.equal((await put(users.admin, randomUUID(), { durationSeconds: 60 })).status, 404);
      assert.equal(
        (await put(users.admin, membershipOf(users.target), { durationSeconds: 60 }, randomUUID()))
          .status,
        404,
      );
      assert.equal((await put(users.admin, 'not-a-uuid', { durationSeconds: 60 })).status, 400);
      const wrongMethod = await fetch(
        `${base}/servers/${f.serverId}/members/${membershipOf(users.target)}/timeout`,
        { method: 'POST', headers: { 'x-user-id': users.admin } },
      );
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get('allow'), 'PUT, DELETE');
    },
  );

  await t.test(
    'PUT enqueues member.timeout.updated now and member.timeout.expired at until',
    async () => {
      f.outbox.length = 0;
      const response = await put(users.admin, membershipOf(users.target), { durationSeconds: 300 });
      const { until } = (await response.json()) as { until: string };
      assert.equal(f.outbox.length, 2);
      const [updated, expired] = f.outbox;
      assert.equal(updated!.type, 'member.timeout.updated');
      assert.deepEqual(updated!.payload, { serverId: f.serverId, userId: users.target, until });
      assert.equal(updated!.nextRetryAt, null);
      assert.equal(updated!.attempts, 0);
      assert.equal(expired!.type, 'member.timeout.expired');
      assert.deepEqual(expired!.payload, { serverId: f.serverId, userId: users.target });
      assert.equal(expired!.nextRetryAt?.toISOString(), until);
      assert.equal(expired!.occurredAt.toISOString(), until);
      assert.equal(expired!.attempts, 0);
      assert.notEqual(updated!.id, expired!.id);
    },
  );

  await t.test(
    'DELETE lifts at once, is idempotent and only notifies an active timeout',
    async () => {
      f.outbox.length = 0;
      assert.ok(f.timeouts.has(users.target));
      const actionsBefore = f.moderationActions.length;
      for (const [label, actor, status] of [
        ['regular member', users.regular, 403],
        ['self', users.target, 403],
      ] as const) {
        const response = await del(actor, membershipOf(users.target));
        assert.equal(response.status, status, label);
      }
      assert.equal((await del(users.admin, membershipOf(users.admin))).status, 400);
      assert.equal((await del(users.admin, membershipOf(users.owner))).status, 409);
      assert.equal((await del(users.admin, membershipOf(users.equal))).status, 403);

      const lifted = await del(users.admin, membershipOf(users.target));
      assert.equal(lifted.status, 204);
      assert.equal(await lifted.text(), '');
      assert.equal(f.timeouts.has(users.target), false);
      assert.equal(f.moderationActions.length, actionsBefore + 1);
      assert.equal(f.moderationActions.at(-1)?.action, 'TIMEOUT_REMOVED');
      assert.equal(f.moderationActions.at(-2)?.action, 'TIMEOUT_APPLIED');
      assert.deepEqual(
        f.outbox.map(({ type, payload }) => ({ type, payload })),
        [
          {
            type: 'member.timeout.updated',
            payload: { serverId: f.serverId, userId: users.target, until: null },
          },
        ],
      );

      const again = await del(users.admin, membershipOf(users.target));
      assert.equal(again.status, 204);
      assert.equal(f.outbox.length, 1);
      assert.equal(f.moderationActions.length, actionsBefore + 1);

      // Una fila ya vencida se borra sin avisar: no cambia nada para nadie.
      f.timeouts.set(users.target, {
        until: new Date(Date.now() - 1000),
        moderatorId: users.admin,
        reason: null,
      });
      assert.equal((await del(users.admin, membershipOf(users.target))).status, 204);
      assert.equal(f.timeouts.has(users.target), false);
      assert.equal(f.outbox.length, 1);
      assert.equal((await del(users.admin, randomUUID())).status, 404);
      assert.equal(f.moderationActions.length, actionsBefore + 1);
    },
  );

  await t.test('GET members/me/timeout returns the own active timeout, or null', async () => {
    const mine = (actor: string | null, sid = f.serverId) =>
      fetch(`${base}/servers/${sid}/members/me/timeout`, {
        headers: actor ? { 'x-user-id': actor } : {},
      });
    f.timeouts.clear();
    const free = await mine(users.target);
    assert.equal(free.status, 200);
    assert.equal(free.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await free.json(), { timedOutUntil: null });

    const { until } = (await (
      await put(users.admin, membershipOf(users.target), { durationSeconds: 600 })
    ).json()) as { until: string };
    assert.deepEqual(await (await mine(users.target)).json(), { timedOutUntil: until });
    // Cada uno ve solo el suyo.
    assert.deepEqual(await (await mine(users.regular)).json(), { timedOutUntil: null });

    // Vencido: equivale a no aislado.
    f.timeouts.set(users.target, {
      until: new Date(Date.now() - 1000),
      moderatorId: users.admin,
      reason: null,
    });
    assert.deepEqual(await (await mine(users.target)).json(), { timedOutUntil: null });

    // El owner nunca figura aislado, aunque quede una fila.
    f.timeouts.set(users.owner, {
      until: new Date(Date.now() + 60_000),
      moderatorId: users.admin,
      reason: null,
    });
    assert.deepEqual(await (await mine(users.owner)).json(), { timedOutUntil: null });

    await assertProblemDetails(await mine(users.outsider), { status: 403 });
    await assertProblemDetails(await mine(users.target, randomUUID()), { status: 404 });
    await assertProblemDetails(await mine(users.target, 'not-a-uuid'), { status: 400 });
    const wrongMethod = await fetch(`${base}/servers/${f.serverId}/members/me/timeout`, {
      method: 'PUT',
      headers: { 'x-user-id': users.target, 'content-type': 'application/json' },
      body: JSON.stringify({ durationSeconds: 60 }),
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'GET');
  });
});
