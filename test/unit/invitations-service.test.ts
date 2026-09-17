import assert from 'node:assert/strict';
import test from 'node:test';
import type { Invitation } from '../../src/generated/prisma/client.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';
import type { InvitationCodeGenerator } from '../../src/modules/invitations/invitation-code-generator.js';
import type { InvitationsRepository } from '../../src/modules/invitations/invitations.repository.js';
import { InvitationsService } from '../../src/modules/invitations/invitations.service.js';
import type { InvitePermissionChecker } from '../../src/modules/invitations/invite-permission-checker.js';

const serverId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const invitationId = '33333333-3333-4333-8333-333333333333';
const now = new Date('2026-09-17T12:00:00.000Z');
const createdAt = new Date('2026-09-17T11:00:00.000Z');

interface FixtureOptions {
  serverExists?: boolean;
  allowCreate?: boolean;
  allowRevoke?: boolean;
  createErrors?: unknown[];
  revokeCount?: number;
  invitation?: Invitation | null;
}

const fixture = (options: FixtureOptions = {}) => {
  const calls: string[] = [];
  const events: DomainEvent[] = [];
  let generated = 0;
  const invitation: Invitation =
    options.invitation === undefined
      ? {
          id: invitationId,
          serverId,
          code: 'generated-1',
          createdBy: userId,
          expiresAt: null,
          maxUses: null,
          uses: 0,
          revokedAt: null,
          createdAt,
        }
      : options.invitation!;
  const createErrors = [...(options.createErrors ?? [])];
  const transactionRepository = {
    create: async () => {
      calls.push('create');
      if (createErrors.length) throw createErrors.shift();
      return invitation;
    },
    revokeIfActive: async () => {
      calls.push('revoke');
      return { count: options.revokeCount ?? 1 };
    },
    findByServer: async () => {
      calls.push('find');
      return invitation;
    },
  };
  const outbox = {
    append: async (receivedEvents: readonly DomainEvent[]) => {
      calls.push('outbox');
      events.push(...receivedEvents);
    },
  };
  const repository = {
    serverExists: async () => {
      calls.push('serverExists');
      return options.serverExists ?? true;
    },
    transaction: async <T>(
      work: (repository: typeof transactionRepository, outbox: typeof outbox) => Promise<T>,
    ) => {
      calls.push('transaction');
      return work(transactionRepository, outbox);
    },
  } as unknown as InvitationsRepository;
  const permissionChecker: InvitePermissionChecker = {
    canGenerateInvite: async () => {
      calls.push('canGenerate');
      return options.allowCreate ?? true;
    },
    canRevokeInvite: async () => {
      calls.push('canRevoke');
      return options.allowRevoke ?? true;
    },
  };
  const codeGenerator: InvitationCodeGenerator = {
    generate: () => {
      calls.push('generate');
      generated++;
      return `generated-${generated}`;
    },
  };
  return {
    service: new InvitationsService(repository, permissionChecker, codeGenerator, () => now),
    calls,
    events,
    generated: () => generated,
  };
};

test('InvitationsService creates an invitation and an exact event without its bearer code', async () => {
  const { service, calls, events } = fixture();
  const response = await service.create(serverId, userId, { expiresAt: null, maxUses: null });

  assert.equal(response.id, invitationId);
  assert.deepEqual(calls, [
    'serverExists',
    'canGenerate',
    'generate',
    'transaction',
    'create',
    'outbox',
  ]);
  assert.equal(events.length, 1);
  const event = events[0]!;
  assert.equal(event.type, 'invitation.created');
  assert.equal(event.occurredAt, createdAt);
  assert.match(event.eventId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(event.payload, {
    invitationId,
    serverId,
    createdBy: userId,
    expiresAt: null,
    maxUses: null,
    createdAt: createdAt.toISOString(),
  });
  assert.equal('code' in event.payload, false);
});

test('InvitationsService rejects invalid expiration before any dependency call', async () => {
  const { service, calls } = fixture();
  await assert.rejects(
    service.create(serverId, userId, { expiresAt: new Date(now), maxUses: null }),
    BadRequestError,
  );
  assert.deepEqual(calls, []);
});

test('InvitationsService stops before code generation and transaction when creation is denied', async (t) => {
  await t.test('missing server', async () => {
    const { service, calls, generated } = fixture({ serverExists: false });
    await assert.rejects(
      service.create(serverId, userId, { expiresAt: null, maxUses: null }),
      NotFoundError,
    );
    assert.deepEqual(calls, ['serverExists']);
    assert.equal(generated(), 0);
  });

  await t.test('permission denied', async () => {
    const { service, calls, generated } = fixture({ allowCreate: false });
    await assert.rejects(
      service.create(serverId, userId, { expiresAt: null, maxUses: null }),
      ForbiddenError,
    );
    assert.deepEqual(calls, ['serverExists', 'canGenerate']);
    assert.equal(generated(), 0);
  });
});

test('InvitationsService retries only invitation-code collisions', async (t) => {
  const collision = () => ({ code: 'P2002', meta: { target: ['code'] } });

  await t.test('succeeds after three retries', async () => {
    const { service, generated, events } = fixture({
      createErrors: [collision(), collision(), collision()],
    });
    await service.create(serverId, userId, { expiresAt: null, maxUses: null });
    assert.equal(generated(), 4);
    assert.equal(events.length, 1);
  });

  await t.test('exhausts the initial attempt plus three retries', async () => {
    const { service, generated, events } = fixture({
      createErrors: [collision(), collision(), collision(), collision()],
    });
    await assert.rejects(
      service.create(serverId, userId, { expiresAt: null, maxUses: null }),
      (error: unknown) => (error as { code?: string }).code === 'P2002',
    );
    assert.equal(generated(), 4);
    assert.equal(events.length, 0);
  });

  await t.test('does not retry another unique constraint', async () => {
    const { service, generated } = fixture({
      createErrors: [{ code: 'P2002', meta: { target: ['serverId'] } }],
    });
    await assert.rejects(service.create(serverId, userId, { expiresAt: null, maxUses: null }));
    assert.equal(generated(), 1);
  });
});

test('InvitationsService revocation is idempotent and emits only for the winning update', async (t) => {
  await t.test('active invitation', async () => {
    const { service, events } = fixture({ revokeCount: 1 });
    await service.revoke(serverId, invitationId, userId);
    assert.equal(events.length, 1);
    assert.deepEqual(
      { type: events[0]?.type, occurredAt: events[0]?.occurredAt, payload: events[0]?.payload },
      {
        type: 'invitation.revoked',
        occurredAt: now,
        payload: { invitationId, serverId, revokedBy: userId, revokedAt: now.toISOString() },
      },
    );
  });

  await t.test('already revoked invitation', async () => {
    const revokedAt = new Date('2026-09-17T11:30:00.000Z');
    const { service, events } = fixture({
      revokeCount: 0,
      invitation: {
        id: invitationId,
        serverId,
        code: 'secret',
        createdBy: userId,
        expiresAt: null,
        maxUses: null,
        uses: 0,
        revokedAt,
        createdAt,
      },
    });
    const response = await service.revoke(serverId, invitationId, userId);
    assert.equal(response.revokedAt, revokedAt.toISOString());
    assert.deepEqual(events, []);
  });
});

test('InvitationsService denial and missing invitation never emit revocation events', async (t) => {
  await t.test('permission denied', async () => {
    const { service, calls, events } = fixture({ allowRevoke: false });
    await assert.rejects(service.revoke(serverId, invitationId, userId), ForbiddenError);
    assert.deepEqual(calls, ['serverExists', 'canRevoke']);
    assert.deepEqual(events, []);
  });

  await t.test('missing invitation', async () => {
    const { service, events } = fixture({ invitation: null, revokeCount: 0 });
    await assert.rejects(service.revoke(serverId, invitationId, userId), NotFoundError);
    assert.deepEqual(events, []);
  });
});
