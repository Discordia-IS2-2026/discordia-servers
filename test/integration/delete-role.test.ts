import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConflictError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test('role deletion integrity, authorization, versions and concurrency in isolated PostgreSQL', async (t) => {
  const db = await createIsolatedPrisma(t);
  const roles = new RolesService(new RolesRepository(db));
  const channels = new ChannelsService(new ChannelsRepository(db));
  const fixture = async () => {
    const ownerId = randomUUID();
    const server = await db.server.create({
      data: { name: 'Delete role', ownerId, defaultPermissions: ['VIEW_CHANNEL', 'MENTION_ROLES'] },
    });
    const stored = [];
    for (const [position, permissions] of [
      ['SEND_MESSAGES'],
      ['SEND_MESSAGES', 'CONNECT_VOICE'],
      ['MANAGE_ROLES', 'SEND_MESSAGES', 'CONNECT_VOICE'],
      ['ADMINISTRATOR'],
      [],
    ].entries())
      stored.push(
        await db.role.create({
          data: { serverId: server.id, name: `Role ${position}`, position, permissions },
        }),
      );
    const [low, target, managerRole, adminRole, high] = stored;
    const member = await db.membership.create({
      data: { serverId: server.id, userId: randomUUID() },
    });
    const secondMember = await db.membership.create({
      data: { serverId: server.id, userId: randomUUID() },
    });
    const admin = await db.membership.create({
      data: { serverId: server.id, userId: randomUUID() },
    });
    const manager = await db.membership.create({
      data: { serverId: server.id, userId: randomUUID() },
    });
    await db.membershipRole.createMany({
      data: [
        { membershipId: member.id, roleId: low!.id },
        { membershipId: member.id, roleId: target!.id },
        { membershipId: secondMember.id, roleId: target!.id },
        { membershipId: admin.id, roleId: adminRole!.id },
        { membershipId: manager.id, roleId: managerRole!.id },
      ],
    });
    const text = await db.channel.create({
      data: { serverId: server.id, name: 'text', type: 'TEXT', position: 0, permissionsVersion: 5 },
    });
    const voice = await db.channel.create({
      data: {
        serverId: server.id,
        name: 'voice',
        type: 'VOICE',
        position: 1,
        permissionsVersion: 3,
      },
    });
    const untouched = await db.channel.create({
      data: {
        serverId: server.id,
        name: 'untouched',
        type: 'TEXT',
        position: 2,
        permissionsVersion: 7,
      },
    });
    await db.channelRolePermission.createMany({
      data: [
        {
          serverId: server.id,
          channelId: text.id,
          channelType: 'TEXT',
          roleId: target!.id,
          allow: ['MENTION_EVERYONE'],
          deny: [],
        },
        {
          serverId: server.id,
          channelId: voice.id,
          channelType: 'VOICE',
          roleId: target!.id,
          allow: [],
          deny: [],
        },
        {
          serverId: server.id,
          channelId: untouched.id,
          channelType: 'TEXT',
          roleId: low!.id,
          allow: [],
          deny: [],
        },
      ],
    });
    return {
      server,
      ownerId,
      low: low!,
      target: target!,
      managerRole: managerRole!,
      adminRole: adminRole!,
      high: high!,
      member,
      secondMember,
      admin,
      manager,
      text,
      voice,
      untouched,
    };
  };
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const versions = async (f: Fixture) =>
    Object.fromEntries(
      (await db.channel.findMany({ where: { serverId: f.server.id } })).map((c) => [
        c.id,
        c.permissionsVersion,
      ]),
    );
  const positions = async (f: Fixture) => {
    const rows = await db.role.findMany({
      where: { serverId: f.server.id },
      orderBy: { position: 'asc' },
    });
    assert.deepEqual(
      rows.map((r) => r.position),
      rows.map((_, i) => i),
    );
    return rows.map((r) => r.id);
  };
  const pauseDeletion = (f: Fixture, actor = f.ownerId, afterChannels = false) => {
    const reached = gate(),
      resume = gate();
    let attempts = 0;
    const repository = new RolesRepository(db);
    const transaction = repository.transaction.bind(repository);
    repository.transaction = (work) =>
      transaction(async (tx) => {
        attempts++;
        if (attempts === 1) {
          if (afterChannels) {
            const read = tx.findChannelsWithRoleOverrides.bind(tx);
            tx.findChannelsWithRoleOverrides = async (...args) => {
              const result = await read(...args);
              reached.resolve();
              await resume.promise;
              return result;
            };
          } else {
            const read = tx.findRole.bind(tx);
            tx.findRole = async (id) => {
              const result = await read(id);
              reached.resolve();
              await resume.promise;
              return result;
            };
          }
        }
        return work(tx);
      });
    // Attach a rejection handler immediately while the concurrent action runs.
    const result = new RolesService(repository).delete(f.server.id, f.target.id, actor).then(
      () => null,
      (error) => error as Error,
    );
    return { reached, resume, result, attempts: () => attempts };
  };

  await t.test(
    'owner/admin/manager delete assigned roles; cascades, defaults, relative order and effective permissions are preserved',
    async () => {
      for (const actorType of ['owner', 'admin', 'manager'] as const) {
        const f = await fixture();
        const actor = actorType === 'owner' ? f.ownerId : f[actorType].userId;
        const events = await db.outboxEvent.count();
        assert.equal(
          (
            await channels.checkMembership({ channelId: f.text.id, userId: f.member.userId })
          ).permissions.includes('CONNECT_VOICE'),
          true,
        );
        await roles.delete(f.server.id, f.target.id, actor);
        assert.deepEqual(await positions(f), [
          f.low.id,
          f.managerRole.id,
          f.adminRole.id,
          f.high.id,
        ]);
        assert.equal(await db.membershipRole.count({ where: { roleId: f.target.id } }), 0);
        assert.equal(await db.channelRolePermission.count({ where: { roleId: f.target.id } }), 0);
        assert.equal(await db.membership.count({ where: { serverId: f.server.id } }), 4);
        assert.equal(
          await db.membershipRole.count({ where: { membershipId: f.member.id, roleId: f.low.id } }),
          1,
        );
        assert.equal(
          await db.channelRolePermission.count({ where: { channelId: f.untouched.id } }),
          1,
        );
        assert.deepEqual(await versions(f), {
          [f.text.id]: 6,
          [f.voice.id]: 4,
          [f.untouched.id]: 7,
        });
        assert.deepEqual(
          (await channels.checkMembership({ channelId: f.text.id, userId: f.member.userId }))
            .permissions,
          ['MENTION_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL'],
        );
        assert.deepEqual(
          (await db.server.findUniqueOrThrow({ where: { id: f.server.id } })).defaultPermissions,
          f.server.defaultPermissions,
        );
        assert.equal(await db.outboxEvent.count(), events);
        await assert.rejects(roles.delete(f.server.id, f.target.id, actor), NotFoundError);
        assert.deepEqual(await versions(f), {
          [f.text.id]: 6,
          [f.voice.id]: 4,
          [f.untouched.id]: 7,
        });
      }
      const f = await fixture();
      const before = await versions(f);
      await roles.delete(f.server.id, f.high.id, f.ownerId);
      assert.deepEqual(
        await versions(f),
        before,
        'unassigned role without overrides changes no channel versions',
      );
      await positions(f);
    },
  );

  await t.test(
    'reject unauthorized actors, equal/superior roles, manager privileges outside scope and foreign resources',
    async () => {
      const f = await fixture(),
        other = await fixture();
      for (const actor of [f.member.userId, randomUUID(), other.admin.userId])
        await assert.rejects(roles.delete(f.server.id, f.target.id, actor), ForbiddenError);
      for (const [actor, protectedRoles] of [
        [f.admin.userId, [f.adminRole, f.high]],
        [f.manager.userId, [f.managerRole, f.adminRole, f.high]],
      ] as const)
        for (const role of protectedRoles)
          await assert.rejects(roles.delete(f.server.id, role.id, actor), ForbiddenError);
      await roles.updatePermissions(f.server.id, f.target.id, f.ownerId, {
        permissions: ['ADMINISTRATOR'],
      });
      await assert.rejects(
        roles.delete(f.server.id, f.target.id, f.manager.userId),
        ForbiddenError,
      );
      await assert.rejects(roles.delete(f.server.id, other.target.id, f.ownerId), NotFoundError);
      await assert.rejects(roles.delete(f.server.id, randomUUID(), f.ownerId), NotFoundError);
      await assert.rejects(roles.delete(randomUUID(), f.target.id, f.ownerId), NotFoundError);
      assert.deepEqual(await versions(f), { [f.text.id]: 5, [f.voice.id]: 3, [f.untouched.id]: 7 });
      await positions(f);
    },
  );

  await t.test(
    'default role conflict and FK protect all data; replacing/clearing enables deletion',
    async () => {
      for (const replacement of ['clear', 'replace']) {
        const f = await fixture();
        await roles.setDefaultRole(f.server.id, f.ownerId, { roleId: f.target.id });
        const beforeRoles = await db.role.findMany({
          where: { serverId: f.server.id },
          orderBy: { id: 'asc' },
        });
        const beforeAssignments = await db.membershipRole.findMany({
          where: { roleId: f.target.id },
        });
        await assert.rejects(
          roles.delete(f.server.id, f.target.id, f.ownerId),
          (e: unknown) => e instanceof ConflictError && e.code === 'DEFAULT_ROLE_CANNOT_BE_DELETED',
        );
        await assert.rejects(db.role.delete({ where: { id: f.target.id } }), { code: 'P2003' });
        assert.deepEqual(
          await db.role.findMany({ where: { serverId: f.server.id }, orderBy: { id: 'asc' } }),
          beforeRoles,
        );
        assert.deepEqual(
          await db.membershipRole.findMany({ where: { roleId: f.target.id } }),
          beforeAssignments,
        );
        assert.deepEqual(await versions(f), {
          [f.text.id]: 5,
          [f.voice.id]: 3,
          [f.untouched.id]: 7,
        });
        await roles.setDefaultRole(f.server.id, f.ownerId, {
          roleId: replacement === 'clear' ? null : f.low.id,
        });
        await roles.delete(f.server.id, f.target.id, f.ownerId);
        await positions(f);
      }
    },
  );

  await t.test(
    'overflow and injected compaction failure roll back role, cascades, versions and positions',
    async () => {
      const f = await fixture();
      await db.channel.update({
        where: { id: f.text.id },
        data: { permissionsVersion: 2147483647 },
      });
      await assert.rejects(
        roles.delete(f.server.id, f.target.id, f.ownerId),
        (e: unknown) =>
          e instanceof ConflictError && e.code === 'CHANNEL_PERMISSIONS_VERSION_EXHAUSTED',
      );
      await db.channel.update({ where: { id: f.text.id }, data: { permissionsVersion: 5 } });
      await db.$executeRawUnsafe(
        `CREATE FUNCTION fail_role_compaction() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected test failure'; END $$`,
      );
      await db.$executeRawUnsafe(
        `CREATE TRIGGER fail_role_compaction BEFORE UPDATE OF position ON "Role" FOR EACH ROW EXECUTE FUNCTION fail_role_compaction()`,
      );
      try {
        await assert.rejects(roles.delete(f.server.id, f.target.id, f.ownerId));
      } finally {
        await db.$executeRawUnsafe('DROP TRIGGER fail_role_compaction ON "Role"');
        await db.$executeRawUnsafe('DROP FUNCTION fail_role_compaction()');
      }
      assert.deepEqual(await positions(f), [
        f.low.id,
        f.target.id,
        f.managerRole.id,
        f.adminRole.id,
        f.high.id,
      ]);
      assert.equal(await db.membershipRole.count({ where: { roleId: f.target.id } }), 2);
      assert.equal(await db.channelRolePermission.count({ where: { roleId: f.target.id } }), 2);
      assert.deepEqual(await versions(f), { [f.text.id]: 5, [f.voice.id]: 3, [f.untouched.id]: 7 });
    },
  );

  await t.test(
    'a batch using a pre-deletion version gets the existing stable conflict',
    async () => {
      const f = await fixture();
      await roles.delete(f.server.id, f.target.id, f.ownerId);
      await assert.rejects(
        channels.batchRolePermissions(f.server.id, f.text.id, f.ownerId, {
          expectedVersion: 5,
          changes: [{ roleId: f.low.id, allow: [], deny: ['SEND_MESSAGES'] }],
        }),
        (e: unknown) =>
          e instanceof ConflictError && e.code === 'CHANNEL_PERMISSIONS_VERSION_CONFLICT',
      );
    },
  );

  await t.test(
    'two overlapping deletes commit once and the retried duplicate returns 404 without double increments',
    async () => {
      const f = await fixture(),
        paused = pauseDeletion(f);
      await paused.reached.promise;
      try {
        await roles.delete(f.server.id, f.target.id, f.ownerId);
      } finally {
        paused.resume.resolve();
      }
      assert.ok((await paused.result) instanceof NotFoundError);
      assert.ok(paused.attempts() >= 2);
      assert.deepEqual(await versions(f), { [f.text.id]: 6, [f.voice.id]: 4, [f.untouched.id]: 7 });
      await positions(f);
    },
  );

  await t.test(
    'concurrent assignment/removal and reordering cannot leave dangling assignments or position gaps',
    async () => {
      for (const action of ['assign', 'remove', 'reorder', 'create']) {
        const f = await fixture(),
          paused = pauseDeletion(f);
        await paused.reached.promise;
        try {
          if (action === 'assign')
            await roles.assign(f.server.id, f.admin.id, f.target.id, f.ownerId);
          if (action === 'remove')
            await roles.remove(f.server.id, f.member.id, f.target.id, f.ownerId);
          if (action === 'reorder')
            await roles.reorder(f.server.id, f.ownerId, {
              roleIds: [f.high.id, f.adminRole.id, f.managerRole.id, f.low.id, f.target.id],
            });
          if (action === 'create')
            await roles.create(f.server.id, f.ownerId, { name: 'Concurrent' });
        } finally {
          paused.resume.resolve();
        }
        assert.equal(await paused.result, null);
        assert.equal(await db.membershipRole.count({ where: { roleId: f.target.id } }), 0);
        await positions(f);
        assert.deepEqual(await versions(f), {
          [f.text.id]: 6,
          [f.voice.id]: 4,
          [f.untouched.id]: 7,
        });
      }
    },
  );

  await t.test(
    'concurrent default selection or authority revocation is revalidated on retry',
    async () => {
      for (const action of ['default', 'revoke']) {
        const f = await fixture(),
          paused = pauseDeletion(f, action === 'default' ? f.ownerId : f.admin.userId);
        await paused.reached.promise;
        try {
          if (action === 'default')
            await roles.setDefaultRole(f.server.id, f.ownerId, { roleId: f.target.id });
          else await roles.remove(f.server.id, f.admin.id, f.adminRole.id, f.ownerId);
        } finally {
          paused.resume.resolve();
        }
        const error = await paused.result;
        if (action === 'default')
          assert.ok(
            error instanceof ConflictError && error.code === 'DEFAULT_ROLE_CANNOT_BE_DELETED',
          );
        else assert.ok(error instanceof ForbiddenError);
        assert.ok(paused.attempts() >= 2);
        assert.ok(await db.role.findUnique({ where: { id: f.target.id } }));
        assert.deepEqual(await versions(f), {
          [f.text.id]: 5,
          [f.voice.id]: 3,
          [f.untouched.id]: 7,
        });
      }
    },
  );

  await t.test(
    'batch commits first, including a new override unseen by the first delete attempt; delete retries and versions once per affected channel',
    async () => {
      for (const newOverride of [false, true]) {
        const f = await fixture(),
          paused = pauseDeletion(f, f.ownerId, true);
        await paused.reached.promise;
        const channel = newOverride ? f.untouched : f.text;
        try {
          await channels.batchRolePermissions(f.server.id, channel.id, f.ownerId, {
            expectedVersion: channel.permissionsVersion,
            changes: [{ roleId: f.target.id, allow: [], deny: ['SEND_MESSAGES'] }],
          });
        } finally {
          paused.resume.resolve();
        }
        assert.equal(await paused.result, null);
        assert.ok(paused.attempts() >= 2);
        assert.deepEqual(await versions(f), {
          [f.text.id]: newOverride ? 6 : 7,
          [f.voice.id]: 4,
          [f.untouched.id]: newOverride ? 9 : 7,
        });
      }
    },
  );

  await t.test(
    'delete commits first and the overlapping batch retries into a version conflict, without partial writes',
    async () => {
      const f = await fixture(),
        reached = gate(),
        resume = gate();
      const repository = new ChannelsRepository(db),
        transaction = repository.transaction.bind(repository);
      let attempts = 0;
      repository.transaction = (work) =>
        transaction(async (tx, outbox) => {
          attempts++;
          if (attempts === 1) {
            const read = tx.findChannelRolePermissions.bind(tx);
            tx.findChannelRolePermissions = async (...args) => {
              const rows = await read(...args);
              reached.resolve();
              await resume.promise;
              return rows;
            };
          }
          return work(tx, outbox);
        });
      const batch = new ChannelsService(repository)
        .batchRolePermissions(f.server.id, f.text.id, f.ownerId, {
          expectedVersion: 5,
          changes: [
            { roleId: f.target.id, allow: [], deny: ['SEND_MESSAGES'] },
            { roleId: f.low.id, allow: [], deny: ['VIEW_CHANNEL'] },
          ],
        })
        .then(
          () => null,
          (e) => e,
        );
      await reached.promise;
      try {
        await roles.delete(f.server.id, f.target.id, f.ownerId);
      } finally {
        resume.resolve();
      }
      const error = await batch;
      assert.ok(
        error instanceof ConflictError && error.code === 'CHANNEL_PERMISSIONS_VERSION_CONFLICT',
      );
      assert.ok(attempts >= 2);
      assert.equal(
        await db.channelRolePermission.count({ where: { channelId: f.text.id, roleId: f.low.id } }),
        0,
      );
      assert.deepEqual(await versions(f), { [f.text.id]: 6, [f.voice.id]: 4, [f.untouched.id]: 7 });
    },
  );
});
