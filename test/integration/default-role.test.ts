import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { Client } from 'pg';
import { config } from '../../src/config/index.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';
import { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import { InvitationsRepository } from '../../src/modules/invitations/invitations.repository.js';
import { InvitationsService } from '../../src/modules/invitations/invitations.service.js';
import { PrismaInvitePermissionChecker } from '../../src/modules/invitations/prisma-invite-permission-checker.js';
import { PrismaServerBanChecker } from '../../src/modules/invitations/prisma-server-ban-checker.js';
import { CryptoInvitationCodeGenerator } from '../../src/modules/invitations/invitation-code-generator.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { ServersService } from '../../src/modules/servers/servers.service.js';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';

const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test('default role migration is additive, leaves historical servers unconfigured and enforces same-server references', async () => {
  const client = new Client({ connectionString: config.database.url });
  await client.connect();
  const schema = `default_role_migration_${randomUUID().replaceAll('-', '')}`;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const root = new URL('../../prisma/migrations/', import.meta.url);
    const target = '20261024000000_server_default_role';
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name >= target) break;
      if (entry.isDirectory())
        await client.query(await readFile(new URL(`${entry.name}/migration.sql`, root), 'utf8'));
    }
    const serverId = randomUUID();
    await client.query(
      'INSERT INTO "Server" (id,name,"ownerId","updatedAt") VALUES ($1,\'Existing\',$2,now())',
      [serverId, randomUUID()],
    );
    const before = (await client.query('SELECT * FROM "Server"')).rows[0];
    await client.query(await readFile(new URL(`${target}/migration.sql`, root), 'utf8'));
    const after = (await client.query('SELECT * FROM "Server"')).rows[0];
    assert.deepEqual(after, { ...before, defaultRoleId: null });
    const { rows: fresh } = await client.query(
      'INSERT INTO "Server" (id,name,"ownerId","updatedAt") VALUES ($1,\'New\',$2,now()) RETURNING "defaultRoleId"',
      [randomUUID(), randomUUID()],
    );
    assert.equal(fresh[0].defaultRoleId, null);
    await assert.rejects(
      client.query('UPDATE "Server" SET "defaultRoleId"=$1 WHERE id=$2', [randomUUID(), serverId]),
      { code: '23503' },
    );
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});

test('default role configuration and joins against isolated PostgreSQL', async (t) => {
  const db = await createIsolatedPrisma(t);
  const roles = new RolesService(new RolesRepository(db));
  const invitations = (repository = new InvitationsRepository(db)) =>
    new InvitationsService(
      repository,
      new PrismaInvitePermissionChecker(db),
      new CryptoInvitationCodeGenerator(),
      new PrismaServerBanChecker(),
    );
  const fixture = async () => {
    const ownerId = randomUUID();
    const server = await db.server.create({
      data: { name: 'Default role fixture', ownerId, defaultPermissions: ['VIEW_CHANNEL'] },
    });
    const first = await db.role.create({
      data: { serverId: server.id, name: 'First', position: 0, permissions: ['SEND_MESSAGES'] },
    });
    const second = await db.role.create({
      data: { serverId: server.id, name: 'Second', position: 1, permissions: ['CONNECT_VOICE'] },
    });
    const channel = await db.channel.create({
      data: { serverId: server.id, name: 'General', type: 'TEXT', position: 0 },
    });
    const invitation = await db.invitation.create({
      data: {
        serverId: server.id,
        createdBy: ownerId,
        code: randomBytes(24).toString('base64url'),
      },
    });
    const configure = (roleId: string | null) =>
      roles.setDefaultRole(server.id, ownerId, { roleId });
    return { server, ownerId, first, second, channel, invitation, configure };
  };
  const assigned = (userId: string, serverId: string) =>
    db.membershipRole.findMany({
      where: { membership: { userId, serverId } },
      orderBy: { roleId: 'asc' },
    });

  await t.test(
    'owner sets/changes/clears; admin/manager/member/outsider cannot; cross-server FK and deletion protection are real',
    async () => {
      const f = await fixture();
      const other = await fixture();
      assert.equal(f.server.defaultRoleId, null);
      for (const permissions of [['ADMINISTRATOR'], ['MANAGE_ROLES'], []]) {
        const membership = await db.membership.create({
          data: { serverId: f.server.id, userId: randomUUID() },
        });
        const role = await db.role.create({
          data: {
            serverId: f.server.id,
            name: 'Actor',
            position: await db.role.count({ where: { serverId: f.server.id } }),
            permissions,
          },
        });
        await db.membershipRole.create({ data: { membershipId: membership.id, roleId: role.id } });
        for (const roleId of [f.first.id, null])
          await assert.rejects(
            roles.setDefaultRole(f.server.id, membership.userId, { roleId }),
            ForbiddenError,
          );
      }
      await assert.rejects(
        roles.setDefaultRole(f.server.id, randomUUID(), { roleId: f.first.id }),
        ForbiddenError,
      );
      await assert.rejects(f.configure(other.first.id), NotFoundError);
      await assert.rejects(f.configure(randomUUID()), NotFoundError);
      await assert.rejects(
        roles.setDefaultRole(randomUUID(), f.ownerId, { roleId: null }),
        NotFoundError,
      );
      await assert.rejects(
        db.server.update({ where: { id: f.server.id }, data: { defaultRoleId: other.first.id } }),
        { code: 'P2003' },
      );
      assert.equal((await f.configure(f.first.id)).defaultRoleId, f.first.id);
      assert.equal(
        (await roles.managementContext(f.server.id, f.ownerId)).defaultRoleId,
        f.first.id,
      );
      await assert.rejects(db.role.delete({ where: { id: f.first.id } }), { code: 'P2003' });
      await f.configure(f.second.id);
      await db.role.delete({ where: { id: f.first.id } });
      await f.configure(null);
      await db.role.delete({ where: { id: f.second.id } });
      assert.deepEqual(
        (await db.server.findUniqueOrThrow({ where: { id: f.server.id } })).defaultPermissions,
        ['VIEW_CHANNEL'],
      );
    },
  );

  await t.test(
    'joins, duplicate joins, future-only changes, effective permissions and re-entry after leaving',
    async () => {
      const f = await fixture(),
        service = invitations();
      const early = randomUUID(),
        user = randomUUID(),
        later = randomUUID();
      await service.join(f.invitation.code, early);
      assert.equal((await assigned(early, f.server.id)).length, 0);
      await f.configure(f.first.id);
      const duplicates = await Promise.all([
        service.join(f.invitation.code, user),
        service.join(f.invitation.code, user),
      ]);
      assert.equal(duplicates.filter((result) => !result.alreadyMember).length, 1);
      assert.deepEqual(
        (await assigned(user, f.server.id)).map((r) => r.roleId),
        [f.first.id],
      );
      const channels = new ChannelsService(new ChannelsRepository(db));
      assert.deepEqual(
        (await channels.checkMembership({ channelId: f.channel.id, userId: user })).permissions,
        ['SEND_MESSAGES', 'VIEW_CHANNEL'],
      );
      await f.configure(f.second.id);
      const before = await db.invitation.findUniqueOrThrow({ where: { id: f.invitation.id } });
      const outboxBefore = await db.outboxEvent.count();
      assert.equal((await service.join(f.invitation.code, user)).alreadyMember, true);
      await service.join(f.invitation.code, early);
      assert.equal((await assigned(early, f.server.id)).length, 0);
      assert.equal(
        (await db.invitation.findUniqueOrThrow({ where: { id: f.invitation.id } })).uses,
        before.uses,
      );
      assert.equal(await db.outboxEvent.count(), outboxBefore);
      assert.deepEqual(
        (await assigned(user, f.server.id)).map((r) => r.roleId),
        [f.first.id],
      );
      await service.join(f.invitation.code, later);
      assert.deepEqual(
        (await assigned(later, f.server.id)).map((r) => r.roleId),
        [f.second.id],
      );
      // Real leave removes MembershipRole through cascade. Re-entry uses today's default.
      const { MembershipsService } =
        await import('../../src/modules/memberships/memberships.service.js');
      const { MembershipsRepository } =
        await import('../../src/modules/memberships/memberships.repository.js');
      await new MembershipsService(new MembershipsRepository(db)).leave(f.server.id, user);
      assert.equal((await assigned(user, f.server.id)).length, 0);
      await service.join(f.invitation.code, user);
      assert.deepEqual(
        (await assigned(user, f.server.id)).map((r) => r.roleId),
        [f.second.id],
      );
      await f.configure(null);
      const unconfigured = randomUUID();
      await service.join(f.invitation.code, unconfigured);
      assert.equal((await assigned(unconfigured, f.server.id)).length, 0);
      assert.deepEqual(
        (await assigned(later, f.server.id)).map((r) => r.roleId),
        [f.second.id],
      );
      const ownerCreated = await new ServersService(new ServersRepository(db)).create(
        randomUUID(),
        { name: 'Bootstrap' },
      );
      assert.equal(
        (await db.server.findUniqueOrThrow({ where: { id: ownerCreated.id } })).defaultRoleId,
        null,
      );
      assert.equal(
        await db.membershipRole.count({ where: { membership: { serverId: ownerCreated.id } } }),
        0,
      );
    },
  );

  await t.test(
    'failed automatic assignment or outbox write rolls back membership, assignment, uses and event',
    async () => {
      for (const table of ['MembershipRole', 'OutboxEvent']) {
        const f = await fixture(),
          userId = randomUUID();
        await f.configure(f.first.id);
        const before = await db.outboxEvent.count();
        await db.$executeRawUnsafe(
          `CREATE FUNCTION fail_default_role_join() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected test failure'; END $$`,
        );
        await db.$executeRawUnsafe(
          `CREATE TRIGGER fail_default_role_join BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION fail_default_role_join()`,
        );
        try {
          await assert.rejects(invitations().join(f.invitation.code, userId));
        } finally {
          await db.$executeRawUnsafe(`DROP TRIGGER fail_default_role_join ON "${table}"`);
          await db.$executeRawUnsafe('DROP FUNCTION fail_default_role_join()');
        }
        assert.equal(await db.membership.count({ where: { serverId: f.server.id, userId } }), 0);
        assert.equal((await assigned(userId, f.server.id)).length, 0);
        assert.equal(
          (await db.invitation.findUniqueOrThrow({ where: { id: f.invitation.id } })).uses,
          0,
        );
        assert.equal(await db.outboxEvent.count(), before);
      }
    },
  );

  await t.test(
    'an in-flight join holds the old default through commit; changing it waits',
    async () => {
      const f = await fixture(),
        userId = randomUUID();
      await f.configure(f.first.id);
      const locked = gate(),
        resume = gate();
      const repository = new InvitationsRepository(db);
      const original = repository.transaction.bind(repository);
      let first = true;
      repository.transaction = (work) =>
        original(async (tx, outbox) => {
          const read = tx.findServer.bind(tx);
          tx.findServer = async (id) => {
            const server = await read(id);
            if (first) {
              first = false;
              locked.resolve();
              await resume.promise;
            }
            return server;
          };
          return work(tx, outbox);
        });
      const joining = invitations(repository).join(f.invitation.code, userId);
      await locked.promise;
      let changed = false;
      const changing = f.configure(f.second.id).then(() => {
        changed = true;
      });
      try {
        await setTimeout(30);
        assert.equal(changed, false);
      } finally {
        resume.resolve();
      }
      await Promise.all([joining, changing]);
      assert.deepEqual(
        (await assigned(userId, f.server.id)).map((r) => r.roleId),
        [f.first.id],
      );
      assert.equal(
        (await db.server.findUniqueOrThrow({ where: { id: f.server.id } })).defaultRoleId,
        f.second.id,
      );
    },
  );

  await t.test(
    'a concurrent committed default change makes the waiting join retry and use the new role',
    async () => {
      const f = await fixture(),
        userId = randomUUID();
      await f.configure(f.first.id);
      const written = gate(),
        resume = gate();
      const repository = new RolesRepository(db);
      const original = repository.transaction.bind(repository);
      repository.transaction = (work) =>
        original(async (tx) => {
          const update = tx.updateDefaultRole.bind(tx);
          tx.updateDefaultRole = async (id, roleId) => {
            const result = await update(id, roleId);
            written.resolve();
            await resume.promise;
            return result;
          };
          return work(tx);
        });
      const changing = new RolesService(repository).setDefaultRole(f.server.id, f.ownerId, {
        roleId: f.second.id,
      });
      await written.promise;
      let joined = false;
      const joining = invitations()
        .join(f.invitation.code, userId)
        .then(() => {
          joined = true;
        });
      try {
        await setTimeout(30);
        assert.equal(joined, false);
      } finally {
        resume.resolve();
      }
      await Promise.all([changing, joining]);
      assert.deepEqual(
        (await assigned(userId, f.server.id)).map((r) => r.roleId),
        [f.second.id],
      );
      assert.equal(
        (await db.invitation.findUniqueOrThrow({ where: { id: f.invitation.id } })).uses,
        1,
      );
      assert.equal(
        await db.outboxEvent.count({
          where: { type: 'membership.added', payload: { path: ['userId'], equals: userId } },
        }),
        1,
      );
    },
  );

  await t.test(
    'deleting the whole server is still possible with its default role selected',
    async () => {
      const f = await fixture();
      await f.configure(f.first.id);
      await invitations().join(f.invitation.code, randomUUID());
      await new ServersService(new ServersRepository(db)).delete(
        f.server.id,
        f.ownerId,
        f.server.name,
      );
      assert.equal(await db.role.count({ where: { serverId: f.server.id } }), 0);
      assert.equal(await db.membership.count({ where: { serverId: f.server.id } }), 0);
    },
  );
});
