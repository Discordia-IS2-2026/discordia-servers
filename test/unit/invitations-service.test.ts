import assert from 'node:assert/strict';
import test from 'node:test';
import type { Invitation } from '../../src/generated/prisma/client.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';
import type { InvitationCodeGenerator } from '../../src/modules/invitations/invitation-code-generator.js';
import type { InvitationsRepository } from '../../src/modules/invitations/invitations.repository.js';
import { InvitationsService } from '../../src/modules/invitations/invitations.service.js';
import type { InvitePermissionChecker } from '../../src/modules/invitations/invite-permission-checker.js';
import type { ServerBanChecker } from '../../src/modules/invitations/server-ban-checker.js';

const serverId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const invitationId = '33333333-3333-4333-8333-333333333333';
const now = new Date('2026-09-17T12:00:00.000Z');
const createdAt = new Date('2026-09-17T11:00:00.000Z');

interface FixtureOptions {
  defaultRoleId?: string | null;
  failDefaultRole?: boolean;
  serverExists?: boolean;
  suspended?: boolean;
  allowCreate?: boolean;
  denyCreateInTransaction?: boolean;
  allowRevoke?: boolean;
  createErrors?: unknown[];
  revokeCount?: number;
  invitation?: Invitation | null;
  existingMembership?: boolean;
  membershipCreated?: boolean;
  banned?: boolean;
  failJoinAt?: 'membership' | 'increment' | 'outbox';
  previewInvitation?: {
    expiresAt: Date | null;
    maxUses: number | null;
    uses: number;
    revokedAt: Date | null;
    server: { id: string; name: string; iconUrl: string | null; suspendedAt?: Date | null };
  } | null;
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
  const server = {
    id: serverId,
    suspendedAt: options.suspended ? now : null,
    defaultRoleId: options.defaultRoleId ?? null,
  };
  const transactionRepository = {
    assignDefaultRole: async (membershipId: string, roleId: string) => {
      assert.equal(membershipId, '44444444-4444-4444-8444-444444444444');
      assert.equal(roleId, options.defaultRoleId);
      calls.push('assignDefaultRole');
      if (options.failDefaultRole) throw new Error('default role failed');
    },
    findServer: async () => {
      calls.push('findServer');
      return server;
    },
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
    findByCode: async () => {
      calls.push('findByCode');
      return invitation;
    },
    findMembership: async () => {
      calls.push('findMembership');
      return options.existingMembership
        ? { id: '44444444-4444-4444-8444-444444444444', serverId, userId, joinedAt: createdAt }
        : null;
    },
    createMembershipIfAbsent: async () => {
      calls.push('createMembership');
      if (options.failJoinAt === 'membership') throw new Error('membership failed');
      return {
        membership: {
          id: '44444444-4444-4444-8444-444444444444',
          serverId,
          userId,
          joinedAt: now,
        },
        created: options.membershipCreated ?? true,
      };
    },
    incrementUses: async () => {
      calls.push('incrementUses');
      if (options.failJoinAt === 'increment') throw new Error('increment failed');
      return invitation;
    },
  };
  const outbox = {
    append: async (receivedEvents: readonly DomainEvent[]) => {
      calls.push('outbox');
      if (options.failJoinAt === 'outbox') throw new Error('outbox failed');
      events.push(...receivedEvents);
    },
  };
  const repository = {
    findPreviewByCode: async () => {
      calls.push('preview');
      if (options.previewInvitation !== undefined) return options.previewInvitation;
      if (!invitation) return null;
      return {
        expiresAt: invitation.expiresAt,
        maxUses: invitation.maxUses,
        uses: invitation.uses,
        revokedAt: invitation.revokedAt,
        server: {
          id: serverId,
          name: 'Engineering',
          iconUrl: null,
          suspendedAt: server.suspendedAt,
        },
      };
    },
    findServer: async () => {
      calls.push('findServer');
      return (options.serverExists ?? true) ? server : null;
    },
    transaction: async <T>(
      work: (
        repository: typeof transactionRepository,
        eventRepository: typeof outbox,
      ) => Promise<T>,
    ) => {
      calls.push('transaction');
      return work(transactionRepository, outbox);
    },
  } as unknown as InvitationsRepository;
  const permissionChecker: InvitePermissionChecker = {
    canGenerateInvite: async (_userId, _serverId, reader) => {
      calls.push('canGenerate');
      if (reader && options.denyCreateInTransaction) return false;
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
  const banChecker: ServerBanChecker = {
    isBanned: async () => {
      calls.push('isBanned');
      return options.banned ?? false;
    },
  };
  return {
    service: new InvitationsService(
      repository,
      permissionChecker,
      codeGenerator,
      banChecker,
      () => now,
    ),
    calls,
    events,
    generated: () => generated,
  };
};

test('InvitationsService returns the minimal preview without opening a transaction', async () => {
  const { service, calls, events } = fixture({
    previewInvitation: {
      expiresAt: null,
      maxUses: 2,
      uses: 1,
      revokedAt: null,
      server: {
        id: serverId,
        name: 'Engineering',
        iconUrl: 'https://media.discordia.test/icon.png',
      },
    },
  });

  assert.deepEqual(await service.preview('a'.repeat(32)), {
    serverId,
    serverName: 'Engineering',
    serverIconUrl: 'https://media.discordia.test/icon.png',
  });
  assert.deepEqual(calls, ['preview']);
  assert.deepEqual(events, []);
});

test('InvitationsService hides every unavailable preview behind the same error', async (t) => {
  const active = {
    expiresAt: null,
    maxUses: null,
    uses: 0,
    revokedAt: null,
    server: { id: serverId, name: 'Engineering', iconUrl: null },
  };
  const cases = [
    { name: 'missing', invitation: null },
    { name: 'expired', invitation: { ...active, expiresAt: new Date(now) } },
    { name: 'revoked', invitation: { ...active, revokedAt: new Date(now) } },
    { name: 'uses exhausted', invitation: { ...active, maxUses: 1, uses: 1 } },
  ];

  for (const unavailable of cases) {
    await t.test(unavailable.name, async () => {
      const { service, calls, events } = fixture({ previewInvitation: unavailable.invitation });
      await assert.rejects(
        service.preview('a'.repeat(32)),
        (error: unknown) =>
          error instanceof NotFoundError && error.detail === 'invitation is invalid or unavailable',
      );
      assert.deepEqual(calls, ['preview']);
      assert.deepEqual(events, []);
    });
  }
});

test('invitation creation revalidates authorization inside the transaction before business/outbox writes', async () => {
  const { service, calls, events } = fixture({ denyCreateInTransaction: true });
  await assert.rejects(
    service.create(serverId, userId, { expiresAt: null, maxUses: null }),
    ForbiddenError,
  );
  assert.deepEqual(calls, ['findServer', 'canGenerate', 'generate', 'transaction', 'canGenerate']);
  assert.deepEqual(events, []);
});

test('InvitationsService creates an invitation and an exact event without its bearer code', async () => {
  const { service, calls, events } = fixture();
  const response = await service.create(serverId, userId, { expiresAt: null, maxUses: null });

  assert.equal(response.id, invitationId);
  assert.deepEqual(calls, [
    'findServer',
    'canGenerate',
    'generate',
    'transaction',
    'canGenerate',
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
    assert.deepEqual(calls, ['findServer']);
    assert.equal(generated(), 0);
  });

  await t.test('permission denied', async () => {
    const { service, calls, generated } = fixture({ allowCreate: false });
    await assert.rejects(
      service.create(serverId, userId, { expiresAt: null, maxUses: null }),
      ForbiddenError,
    );
    assert.deepEqual(calls, ['findServer', 'canGenerate']);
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
    assert.deepEqual(calls, ['findServer', 'canRevoke']);
    assert.deepEqual(events, []);
  });

  await t.test('missing invitation', async () => {
    const { service, events } = fixture({ invitation: null, revokeCount: 0 });
    await assert.rejects(service.revoke(serverId, invitationId, userId), NotFoundError);
    assert.deepEqual(events, []);
  });
});

test('new joins assign the configured default before uses/outbox, while duplicate joins never assign it', async () => {
  for (const options of [
    { defaultRoleId: 'default-role' },
    { defaultRoleId: 'default-role', existingMembership: true },
    { defaultRoleId: 'default-role', membershipCreated: false },
    { defaultRoleId: null },
  ]) {
    const { service, calls } = fixture(options);
    await service.join('a'.repeat(32), userId);
    const shouldAssign =
      !!options.defaultRoleId && !options.existingMembership && options.membershipCreated !== false;
    assert.equal(calls.includes('assignDefaultRole'), shouldAssign);
    if (shouldAssign) {
      assert(calls.indexOf('createMembership') < calls.indexOf('assignDefaultRole'));
      assert(calls.indexOf('assignDefaultRole') < calls.indexOf('incrementUses'));
      assert(calls.indexOf('assignDefaultRole') < calls.indexOf('outbox'));
    }
  }
});

test('failed automatic assignment stops uses and outbox writes', async () => {
  const { service, calls, events } = fixture({
    defaultRoleId: 'default-role',
    failDefaultRole: true,
  });
  await assert.rejects(service.join('a'.repeat(32), userId), /default role failed/);
  assert(!calls.includes('incrementUses'));
  assert(!calls.includes('outbox'));
  assert.deepEqual(events, []);
});

test('InvitationsService joins a server and emits the existing membership event', async () => {
  const { service, calls, events } = fixture();
  const response = await service.join('a'.repeat(32), userId);

  assert.deepEqual(response, { serverId, alreadyMember: false });
  assert.deepEqual(calls, [
    'transaction',
    'findByCode',
    'findServer',
    'findMembership',
    'isBanned',
    'createMembership',
    'incrementUses',
    'outbox',
  ]);
  assert.equal(events.length, 1);
  assert.deepEqual(
    { type: events[0]?.type, occurredAt: events[0]?.occurredAt, payload: events[0]?.payload },
    {
      type: 'membership.added',
      occurredAt: now,
      payload: {
        membershipId: '44444444-4444-4444-8444-444444444444',
        serverId,
        userId,
        joinedAt: now.toISOString(),
      },
    },
  );
});

test('InvitationsService treats unavailable invitations uniformly without later effects', async (t) => {
  const active: Invitation = {
    id: invitationId,
    serverId,
    code: 'a'.repeat(32),
    createdBy: userId,
    expiresAt: null,
    maxUses: null,
    uses: 0,
    revokedAt: null,
    createdAt,
  };
  const cases: Array<{ name: string; invitation: Invitation | null; calls: string[] }> = [
    { name: 'missing', invitation: null, calls: ['transaction', 'findByCode'] },
    {
      name: 'expired',
      invitation: { ...active, expiresAt: new Date(now) },
      calls: ['transaction', 'findByCode', 'findServer', 'findMembership'],
    },
    {
      name: 'revoked',
      invitation: { ...active, revokedAt: new Date(now) },
      calls: ['transaction', 'findByCode', 'findServer', 'findMembership'],
    },
    {
      name: 'uses exhausted',
      invitation: { ...active, maxUses: 1, uses: 1 },
      calls: ['transaction', 'findByCode', 'findServer', 'findMembership'],
    },
  ];

  for (const unavailable of cases) {
    await t.test(unavailable.name, async () => {
      const { service, calls, events } = fixture({ invitation: unavailable.invitation });
      await assert.rejects(service.join('a'.repeat(32), userId), NotFoundError);
      assert.deepEqual(calls, unavailable.calls);
      assert.deepEqual(events, []);
    });
  }
});

test('InvitationsService returns an existing member without consuming the invitation', async () => {
  const { service, calls, events } = fixture({
    existingMembership: true,
    invitation: {
      id: invitationId,
      serverId,
      code: 'a'.repeat(32),
      createdBy: userId,
      expiresAt: new Date(now.getTime() - 1),
      maxUses: 1,
      uses: 1,
      revokedAt: new Date(now.getTime() - 1),
      createdAt,
    },
  });

  assert.deepEqual(await service.join('a'.repeat(32), userId), {
    serverId,
    alreadyMember: true,
  });
  assert.deepEqual(calls, [
    'transaction',
    'findByCode',
    'findServer',
    'findMembership',
    'isBanned',
  ]);
  assert.deepEqual(events, []);
});

test('InvitationsService gives bans precedence over existing or new membership', async (t) => {
  for (const existingMembership of [false, true]) {
    await t.test(existingMembership ? 'existing member' : 'new member', async () => {
      const { service, calls, events } = fixture({ banned: true, existingMembership });
      await assert.rejects(service.join('a'.repeat(32), userId), ForbiddenError);
      assert.equal(calls.includes('createMembership'), false);
      assert.equal(calls.includes('incrementUses'), false);
      assert.deepEqual(events, []);
    });
  }
});

test('InvitationsService handles a concurrent membership winner idempotently', async () => {
  const { service, calls, events } = fixture({ membershipCreated: false });
  assert.deepEqual(await service.join('a'.repeat(32), userId), {
    serverId,
    alreadyMember: true,
  });
  assert.equal(calls.includes('incrementUses'), false);
  assert.deepEqual(events, []);
});

test('InvitationsService stops join writes after each failure', async (t) => {
  for (const [failure, forbiddenLaterCall] of [
    ['membership', 'incrementUses'],
    ['increment', 'outbox'],
    ['outbox', 'none'],
  ] as const) {
    await t.test(failure, async () => {
      const { service, calls, events } = fixture({ failJoinAt: failure });
      await assert.rejects(service.join('a'.repeat(32), userId));
      if (forbiddenLaterCall !== 'none') assert.equal(calls.includes(forbiddenLaterCall), false);
      assert.deepEqual(events, []);
    });
  }
});

test('InvitationsService blocks every invitation operation while the server is suspended', async (t) => {
  await t.test('preview', async () => {
    const { service } = fixture({ suspended: true });
    await assert.rejects(service.preview('a'.repeat(32)), {
      name: 'ForbiddenError',
      message: 'server is suspended',
    });
  });

  await t.test('create stops before generating a code or opening a transaction', async () => {
    const { service, calls, events, generated } = fixture({ suspended: true });
    await assert.rejects(
      service.create(serverId, userId, { expiresAt: null, maxUses: null }),
      ForbiddenError,
    );
    assert.deepEqual(calls, ['findServer', 'canGenerate']);
    assert.equal(generated(), 0);
    assert.deepEqual(events, []);
  });

  await t.test('revoke leaves the invitation untouched', async () => {
    const { service, calls, events } = fixture({ suspended: true });
    await assert.rejects(service.revoke(serverId, invitationId, userId), ForbiddenError);
    assert.deepEqual(calls, ['findServer', 'canRevoke']);
    assert.deepEqual(events, []);
  });

  for (const existingMembership of [false, true]) {
    await t.test(`join (${existingMembership ? 'existing' : 'new'} member)`, async () => {
      const { service, calls, events } = fixture({ suspended: true, existingMembership });
      await assert.rejects(service.join('a'.repeat(32), userId), {
        name: 'ForbiddenError',
        message: 'server is suspended',
      });
      assert.deepEqual(calls, ['transaction', 'findByCode', 'findServer']);
      assert.deepEqual(events, []);
    });
  }
});
