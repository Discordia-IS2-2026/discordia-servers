import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { CryptoInvitationCodeGenerator } from '../src/modules/invitations/invitation-code-generator.js';
import type { InvitePermissionChecker } from '../src/modules/invitations/invite-permission-checker.js';
import { isInvitationActive } from '../src/modules/invitations/invitation-validity.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const otherServerId = '11111111-1111-4111-8111-222222222222';
const userId = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-09-16T12:00:00.000Z');

interface InvitationRecord {
  id: string;
  serverId: string;
  code: string;
  createdBy: string;
  expiresAt: Date | null;
  maxUses: number | null;
  uses: number;
  revokedAt: Date | null;
  createdAt: Date;
}

interface OutboxRecord {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
  publishedAt: null;
  attempts: number;
  nextRetryAt: null;
}

test('invitation validity rule', async (t) => {
  const active = { revokedAt: null, expiresAt: null, maxUses: null, uses: 0 };

  await t.test('accepts an active invitation without limits', () => {
    assert.equal(isInvitationActive(active, now), true);
  });
  await t.test('accepts an invitation below its use limit', () => {
    assert.equal(isInvitationActive({ ...active, maxUses: 2, uses: 1 }, now), true);
  });
  await t.test('rejects an expired invitation, including the exact instant', () => {
    assert.equal(isInvitationActive({ ...active, expiresAt: new Date(now) }, now), false);
    assert.equal(
      isInvitationActive({ ...active, expiresAt: new Date(now.getTime() - 1) }, now),
      false,
    );
  });
  await t.test('rejects a revoked invitation', () => {
    assert.equal(isInvitationActive({ ...active, revokedAt: new Date(now) }, now), false);
  });
  await t.test('rejects an invitation at its use limit', () => {
    assert.equal(isInvitationActive({ ...active, maxUses: 2, uses: 2 }, now), false);
  });
});

test('cryptographic invitation codes are URL-safe, non-empty and distinct', () => {
  const generator = new CryptoInvitationCodeGenerator();
  const first = generator.generate();
  const second = generator.generate();
  assert.match(first, /^[A-Za-z0-9_-]{32}$/);
  assert.match(second, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(first, second);
});

test('invitation HTTP contract and transactional outbox', async (t) => {
  let sequence = 0;
  let allowCreate = true;
  let allowRevoke = true;
  let failBusinessWrite = false;
  let failOutboxWrite = false;
  let codeCollisionCount = 0;
  const servers = new Set([serverId, otherServerId]);
  const invitations: InvitationRecord[] = [];
  const outboxEvents: OutboxRecord[] = [];

  const tx = {
    invitation: {
      create: async ({ data }: { data: Omit<InvitationRecord, 'id' | 'createdAt'> }) => {
        if (failBusinessWrite) throw new Error('private business failure');
        if (codeCollisionCount > 0) {
          codeCollisionCount--;
          throw { code: 'P2002', meta: { target: ['code'] } };
        }
        sequence++;
        const invitation: InvitationRecord = {
          id: `33333333-3333-4333-8333-${sequence.toString().padStart(12, '0')}`,
          ...data,
          createdAt: now,
        };
        invitations.push(invitation);
        return invitation;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; serverId: string; revokedAt: null };
        data: { revokedAt: Date };
      }) => {
        if (failBusinessWrite) throw new Error('private business failure');
        const invitation = invitations.find(
          (entry) =>
            entry.id === where.id && entry.serverId === where.serverId && entry.revokedAt === null,
        );
        if (!invitation) return { count: 0 };
        invitation.revokedAt = data.revokedAt;
        return { count: 1 };
      },
      findFirst: async ({ where }: { where: { id: string; serverId: string } }) =>
        invitations.find((entry) => entry.id === where.id && entry.serverId === where.serverId) ??
        null,
    },
    outboxEvent: {
      createMany: async ({ data }: { data: OutboxRecord[] }) => {
        if (failOutboxWrite) throw new Error('private outbox failure');
        outboxEvents.push(...structuredClone(data));
        return { count: data.length };
      },
    },
  };
  const db = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        servers.has(where.id) ? { id: where.id } : null,
    },
    $transaction: async (work: (transaction: typeof tx) => unknown) => {
      const invitationSnapshot = structuredClone(invitations);
      const outboxSnapshot = structuredClone(outboxEvents);
      try {
        return await work(tx);
      } catch (error) {
        invitations.splice(0, invitations.length, ...invitationSnapshot);
        outboxEvents.splice(0, outboxEvents.length, ...outboxSnapshot);
        throw error;
      }
    },
  } as unknown as PrismaClient;
  const permissionChecker: InvitePermissionChecker = {
    canGenerateInvite: async () => allowCreate,
    canRevokeInvite: async () => allowRevoke,
  };
  let generatedCode = 0;
  const app = createApp(db, {
    permissionChecker,
    codeGenerator: { generate: () => `generated-code-${++generatedCode}` },
    now: () => new Date(now),
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const create = (
    body: unknown,
    targetServerId = serverId,
    headers: Record<string, string> = { 'x-user-id': userId },
  ) =>
    fetch(`${baseUrl}/servers/${targetServerId}/invites`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const revoke = (invitationId: string, targetServerId = serverId) =>
    fetch(`${baseUrl}/servers/${targetServerId}/invites/${invitationId}`, {
      method: 'DELETE',
      headers: { 'x-user-id': userId },
    });

  await t.test('creates an unlimited invitation and its event atomically', async () => {
    const response = await create({});
    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.code, 'generated-code-1');
    assert.equal(body.expiresAt, null);
    assert.equal(body.maxUses, null);
    assert.equal(body.uses, 0);
    assert.equal(body.revokedAt, null);
    const event = outboxEvents.at(-1);
    assert.equal(event?.type, 'invitation.created');
    assert.deepEqual(event?.payload, {
      invitationId: body.id,
      serverId,
      createdBy: userId,
      expiresAt: null,
      maxUses: null,
      createdAt: now.toISOString(),
    });
    assert.equal('code' in (event?.payload ?? {}), false);
    assert.equal(event?.publishedAt, null);
    assert.equal(event?.attempts, 0);
  });

  await t.test('creates invitations with expiration and use limits', async () => {
    const expiresAt = '2026-10-01T12:00:00.000Z';
    const withExpiration = await create({ expiresAt });
    assert.equal(withExpiration.status, 201);
    assert.equal((await withExpiration.json()).expiresAt, expiresAt);

    const withLimit = await create({ maxUses: 5 });
    assert.equal(withLimit.status, 201);
    assert.equal((await withLimit.json()).maxUses, 5);
  });

  await t.test('rejects invalid expiration and maxUses before writing', async () => {
    const before = invitations.length;
    for (const body of [
      { expiresAt: now.toISOString() },
      { expiresAt: '2026-09-16' },
      { expiresAt: 'invalid' },
      { maxUses: 0 },
      { maxUses: -1 },
      { maxUses: 1.5 },
      { maxUses: 2_147_483_648 },
    ]) {
      assert.equal((await create(body)).status, 400);
    }
    assert.equal(invitations.length, before);
  });

  await t.test('returns forbidden when generation permission is denied', async () => {
    allowCreate = false;
    const response = await create({});
    allowCreate = true;
    await assertProblemDetails(response, {
      status: 403,
      instance: `/servers/${serverId}/invites`,
    });
  });

  await t.test('returns not found for a missing server', async () => {
    const missing = '11111111-1111-4111-8111-999999999999';
    await assertProblemDetails(await create({}, missing), {
      status: 404,
      instance: `/servers/${missing}/invites`,
    });
  });

  await t.test('retries unique-code collisions up to a successful attempt', async () => {
    codeCollisionCount = 3;
    const response = await create({});
    assert.equal(response.status, 201);
    assert.equal((await response.json()).code, `generated-code-${generatedCode}`);
  });

  await t.test('rolls back business data when the outbox fails', async () => {
    const before = invitations.length;
    failOutboxWrite = true;
    const response = await create({});
    failOutboxWrite = false;
    await assertProblemDetails(response, {
      status: 500,
      detail: 'internal server error',
      instance: `/servers/${serverId}/invites`,
    });
    assert.equal(invitations.length, before);
  });

  await t.test('does not write an outbox event when the business write fails', async () => {
    const before = outboxEvents.length;
    failBusinessWrite = true;
    const response = await create({});
    failBusinessWrite = false;
    await assertProblemDetails(response, {
      status: 500,
      detail: 'internal server error',
      instance: `/servers/${serverId}/invites`,
    });
    assert.equal(outboxEvents.length, before);
  });

  await t.test('revokes once and keeps a second revocation idempotent', async () => {
    const createdResponse = await create({});
    const created = await createdResponse.json();
    const first = await revoke(created.id);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.revokedAt, now.toISOString());
    assert.equal(
      isInvitationActive(
        invitations.find((entry) => entry.id === created.id)!,
        now,
      ),
      false,
    );
    const eventsAfterFirst = outboxEvents.filter(
      (event) => event.type === 'invitation.revoked' && event.payload.invitationId === created.id,
    );
    assert.equal(eventsAfterFirst.length, 1);
    assert.deepEqual(eventsAfterFirst[0]?.payload, {
      invitationId: created.id,
      serverId,
      revokedBy: userId,
      revokedAt: now.toISOString(),
    });

    const second = await revoke(created.id);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).revokedAt, firstBody.revokedAt);
    assert.equal(
      outboxEvents.filter(
        (event) => event.type === 'invitation.revoked' && event.payload.invitationId === created.id,
      ).length,
      1,
    );
  });

  await t.test('rolls back revocation when its outbox event fails', async () => {
    const created = await (await create({})).json();
    const eventsBefore = outboxEvents.length;
    failOutboxWrite = true;
    const response = await revoke(created.id);
    failOutboxWrite = false;
    await assertProblemDetails(response, {
      status: 500,
      detail: 'internal server error',
      instance: `/servers/${serverId}/invites/${created.id}`,
    });
    assert.equal(invitations.find((entry) => entry.id === created.id)?.revokedAt, null);
    assert.equal(outboxEvents.length, eventsBefore);
  });

  await t.test('denies revocation without permission', async () => {
    const created = await (await create({})).json();
    allowRevoke = false;
    const response = await revoke(created.id);
    allowRevoke = true;
    assert.equal(response.status, 403);
    assert.equal(invitations.find((entry) => entry.id === created.id)?.revokedAt, null);
  });

  await t.test('hides missing invitations and invitations from another server', async () => {
    assert.equal((await revoke('33333333-3333-4333-8333-999999999999')).status, 404);
    const other = await (await create({}, otherServerId)).json();
    assert.equal((await revoke(other.id, serverId)).status, 404);
  });

  await t.test('validates identity, IDs and methods', async () => {
    assert.equal((await create({}, serverId, {})).status, 401);
    assert.equal((await create({}, 'not-a-uuid')).status, 400);
    assert.equal(
      (
        await fetch(`${baseUrl}/servers/${serverId}/invites`, {
          headers: { 'x-user-id': userId },
        })
      ).status,
      405,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/servers/${serverId}/invites/not-a-uuid`, {
          method: 'DELETE',
          headers: { 'x-user-id': userId },
        })
      ).status,
      400,
    );
  });
});
