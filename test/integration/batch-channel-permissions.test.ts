import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { ALL_PERMISSIONS, permissionsForChannelType } from '../../src/modules/roles/permissions.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('batch overrides: real atomic transactions, versions, HTTP compatibility and concurrent writers', async (t) => {
  const db = await createIsolatedPrisma(t);
  const owner = randomUUID(),
    admin = randomUUID(),
    secondAdmin = randomUUID(),
    manager = randomUUID(),
    member = randomUUID();
  const server = await db.server.create({ data: { name: 'Batch', ownerId: owner } });
  const foreign = await db.server.create({ data: { name: 'Other', ownerId: owner } });
  const roles = await Promise.all(
    [0, 1, 2, 3].map((position) =>
      db.role.create({
        data: {
          serverId: server.id,
          name: `Role ${position}`,
          position,
          permissions: position === 2 ? ['ADMINISTRATOR'] : position === 3 ? ['MANAGE_ROLES'] : [],
        },
      }),
    ),
  );
  const [a, b] = roles;
  const foreignRole = await db.role.create({
    data: { serverId: foreign.id, name: 'Other', position: 0 },
  });
  for (const [userId, role] of [
    [admin, roles[2]],
    [secondAdmin, roles[2]],
    [manager, roles[3]],
    [member, a],
  ] as const) {
    const membership = await db.membership.create({ data: { serverId: server.id, userId } });
    await db.membershipRole.create({ data: { membershipId: membership.id, roleId: role!.id } });
  }
  const channel = (type: 'TEXT' | 'VOICE' = 'TEXT') =>
    db.channel.create({ data: { serverId: server.id, name: randomUUID(), type, position: 0 } });
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    channelId: string,
    method: string,
    suffix = '',
    body?: unknown,
    actor: string | null = owner,
  ) =>
    fetch(`${base}/servers/${server.id}/channels/${channelId}/permissions${suffix}`, {
      method,
      headers: { 'content-type': 'application/json', ...(actor ? { 'x-user-id': actor } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const snapshot = async (id: string) => (await request(id, 'GET')).json();
  const rowCount = (id: string) => db.channelRolePermission.count({ where: { channelId: id } });

  await t.test(
    'GET version, multi-role save, mixed reset and no-op semantics; individual responses stay compatible',
    async () => {
      const c = await channel();
      assert.equal((await snapshot(c.id)).version, 0);
      let response = await request(c.id, 'PUT', '/batch', {
        expectedVersion: 0,
        changes: [
          { roleId: a!.id, allow: ['VIEW_CHANNEL'], deny: [] },
          { roleId: b!.id, allow: [], deny: ['SEND_MESSAGES'] },
        ],
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).version, 1);
      assert.equal(await rowCount(c.id), 2);
      response = await request(
        c.id,
        'PUT',
        '/batch',
        {
          expectedVersion: 1,
          changes: [
            { roleId: a!.id, reset: true },
            { roleId: b!.id, allow: [], deny: [] },
          ],
        },
        admin,
      );
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.deepEqual(result, await snapshot(c.id));
      assert.equal(result.version, 2);
      assert.equal(
        result.data.find((r: { roleId: string }) => r.roleId === a!.id).configured,
        false,
      );
      assert.equal(
        result.data.find((r: { roleId: string }) => r.roleId === b!.id).configured,
        true,
      );
      for (const role of [a, b]) {
        const operation =
          role === a ? { roleId: a!.id, reset: true } : { roleId: b!.id, allow: [], deny: [] };
        assert.equal(
          (
            await (
              await request(c.id, 'PUT', '/batch', { expectedVersion: 2, changes: [operation] })
            ).json()
          ).version,
          2,
        );
      }
      const suffix = `/roles/${b!.id}`;
      assert.deepEqual(await (await request(c.id, 'PUT', suffix, { allow: [], deny: [] })).json(), {
        channelId: c.id,
        roleId: b!.id,
        allow: [],
        deny: [],
      });
      assert.equal((await snapshot(c.id)).version, 2);
      assert.equal(
        (await request(c.id, 'PUT', suffix, { allow: ['VIEW_CHANNEL'], deny: [] })).status,
        200,
      );
      assert.equal((await snapshot(c.id)).version, 3);
      assert.equal((await request(c.id, 'DELETE', suffix)).status, 204);
      assert.equal((await snapshot(c.id)).version, 4);
      assert.equal((await request(c.id, 'DELETE', suffix)).status, 204);
      assert.equal((await snapshot(c.id)).version, 4);
      await assertProblemDetails(
        await request(c.id, 'PUT', '/batch', {
          expectedVersion: 3,
          changes: [{ roleId: a!.id, reset: true }],
        }),
        { status: 409, code: 'CHANNEL_PERMISSIONS_VERSION_CONFLICT' },
      );
      // An absent row and an explicitly empty override differ in persisted configuration.
      await request(c.id, 'PUT', `/roles/${a!.id}`, { allow: [], deny: [] });
      assert.equal((await snapshot(c.id)).version, 5);
    },
  );

  await t.test(
    'validates every change, scope, resource and actor without partial writes',
    async () => {
      for (const type of ['TEXT', 'VOICE'] as const) {
        const c = await channel(type);
        const valid = { roleId: a!.id, allow: [...permissionsForChannelType(type)], deny: [] };
        for (const permission of ALL_PERMISSIONS.filter(
          (p) => !permissionsForChannelType(type).includes(p),
        )) {
          await assertProblemDetails(
            await request(c.id, 'PUT', '/batch', {
              expectedVersion: 0,
              changes: [valid, { roleId: b!.id, allow: [], deny: [permission] }],
            }),
            { status: 400 },
          );
        }
        for (const roleId of [foreignRole.id, randomUUID()])
          await assertProblemDetails(
            await request(c.id, 'PUT', '/batch', {
              expectedVersion: 0,
              changes: [valid, { roleId, reset: true }],
            }),
            { status: 404 },
          );
        for (const actor of [manager, member, randomUUID(), null])
          await assertProblemDetails(
            await request(c.id, 'PUT', '/batch', { expectedVersion: 0, changes: [valid] }, actor),
            { status: actor ? 403 : 401 },
          );
        const wrongMethod = await request(c.id, 'GET', '/batch');
        await assertProblemDetails(wrongMethod, { status: 405 });
        assert.equal(wrongMethod.headers.get('allow'), 'PUT');
        assert.equal(await rowCount(c.id), 0);
        assert.equal((await snapshot(c.id)).version, 0);
        assert.equal(
          (await request(c.id, 'PUT', '/batch', { expectedVersion: 0, changes: [valid] }, admin))
            .status,
          200,
        );
        assert.equal(
          (
            await request(
              c.id,
              'PUT',
              '/batch',
              {
                expectedVersion: 1,
                changes: [{ roleId: roles[3]!.id, allow: [], deny: [] }],
              },
              admin,
            )
          ).status,
          200,
          'administrators may configure roles above their own hierarchy',
        );
      }
    },
  );

  await t.test(
    'a database failure after earlier writes rolls back every row and the version',
    async () => {
      const c = await channel();
      await db.$executeRawUnsafe(
        `CREATE FUNCTION reject_batch_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."roleId" = '${b!.id}' THEN RAISE EXCEPTION 'injected persistence failure'; END IF; RETURN NEW; END $$`,
      );
      await db.$executeRawUnsafe(
        'CREATE TRIGGER reject_batch_test BEFORE INSERT OR UPDATE ON "ChannelRolePermission" FOR EACH ROW EXECUTE FUNCTION reject_batch_test()',
      );
      try {
        const response = await request(c.id, 'PUT', '/batch', {
          expectedVersion: 0,
          changes: [
            { roleId: a!.id, allow: ['VIEW_CHANNEL'], deny: [] },
            { roleId: b!.id, allow: [], deny: [] },
          ],
        });
        const problem = await assertProblemDetails(response, { status: 500 });
        assert.equal(JSON.stringify(problem).includes('injected'), false);
        assert.equal(await rowCount(c.id), 0);
        assert.equal((await snapshot(c.id)).version, 0);
      } finally {
        await db.$executeRawUnsafe('DROP TRIGGER reject_batch_test ON "ChannelRolePermission"');
        await db.$executeRawUnsafe('DROP FUNCTION reject_batch_test()');
      }
    },
  );

  await t.test(
    'same-version writers overlap: exactly one commits; serialization retry rereads version',
    async () => {
      const c = await channel();
      let arrivals = 0,
        attempts = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      class OverlappingRepository extends ChannelsRepository {
        override transaction<T>(
          work: Parameters<ChannelsRepository['transaction']>[0],
        ): Promise<T> {
          return super.transaction(async (repository, outbox) => {
            attempts++;
            const find = repository.findChannel.bind(repository);
            repository.findChannel = async (id) => {
              const result = await find(id);
              if (++arrivals <= 2) {
                if (arrivals === 2) release();
                await gate;
              }
              return result;
            };
            return work(repository, outbox) as Promise<T>;
          });
        }
      }
      const service = new ChannelsService(new OverlappingRepository(db));
      const results = await Promise.allSettled(
        [a, b].map((role, index) =>
          service.batchRolePermissions(server.id, c.id, index === 0 ? admin : secondAdmin, {
            expectedVersion: 0,
            changes: [{ roleId: role!.id, allow: ['VIEW_CHANNEL'], deny: [] }],
          }),
        ),
      );
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rejected.reason.code, 'CHANNEL_PERMISSIONS_VERSION_CONFLICT');
      assert.ok(attempts >= 3, 'a serializable write conflict must rerun the transaction');
      assert.equal((await snapshot(c.id)).version, 1);
      assert.equal(await rowCount(c.id), 1);
    },
  );

  await t.test(
    'individual writes invalidate stale batches and concurrent individual/batch writes are not lost',
    async () => {
      const c = await channel();
      await request(c.id, 'PUT', `/roles/${a!.id}`, { allow: ['VIEW_CHANNEL'], deny: [] });
      await assertProblemDetails(
        await request(c.id, 'PUT', '/batch', {
          expectedVersion: 0,
          changes: [{ roleId: b!.id, allow: [], deny: [] }],
        }),
        { status: 409, code: 'CHANNEL_PERMISSIONS_VERSION_CONFLICT' },
      );
      const fresh = await channel();
      const [batch, individual] = await Promise.all([
        request(fresh.id, 'PUT', '/batch', {
          expectedVersion: 0,
          changes: [{ roleId: a!.id, allow: ['VIEW_CHANNEL'], deny: [] }],
        }),
        request(fresh.id, 'PUT', `/roles/${b!.id}`, { allow: [], deny: ['SEND_MESSAGES'] }),
      ]);
      assert.equal(individual.status, 200);
      assert.ok([200, 409].includes(batch.status));
      assert.equal((await snapshot(fresh.id)).version, batch.status === 200 ? 2 : 1);
      assert.equal(await rowCount(fresh.id), batch.status === 200 ? 2 : 1);
    },
  );

  await t.test(
    'deleting a validated role or channel concurrently never leaves partial batch writes',
    async () => {
      for (const kind of ['role', 'channel']) {
        const c = await channel();
        const role = await db.role.create({
          data: { serverId: server.id, name: randomUUID(), position: kind === 'role' ? 4 : 5 },
        });
        let ready!: () => void, resume!: () => void;
        const reached = new Promise<void>((resolve) => {
          ready = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          resume = resolve;
        });
        class PausingRepository extends ChannelsRepository {
          override transaction<T>(
            work: Parameters<ChannelsRepository['transaction']>[0],
          ): Promise<T> {
            return super.transaction(async (repository, outbox) => {
              const advance = repository.advancePermissionsVersion.bind(repository);
              repository.advancePermissionsVersion = async (...args) => {
                ready();
                await gate;
                return advance(...args);
              };
              return work(repository, outbox) as Promise<T>;
            });
          }
        }
        const service = new ChannelsService(new PausingRepository(db));
        const pending = service.batchRolePermissions(server.id, c.id, owner, {
          expectedVersion: 0,
          changes: [
            { roleId: a!.id, allow: ['VIEW_CHANNEL'], deny: [] },
            { roleId: role.id, allow: [], deny: [] },
          ],
        });
        const settled = Promise.allSettled([pending]);
        await reached;
        if (kind === 'role') await db.role.delete({ where: { id: role.id } });
        else await db.channel.delete({ where: { id: c.id } });
        resume();
        const [result] = await settled;
        assert.equal(result!.status, 'rejected');
        if (result!.status === 'rejected')
          assert.ok(result.reason.status === 404 || result.reason.code === 'P2003');
        assert.equal(await rowCount(c.id), 0);
        if (kind === 'role') assert.equal((await snapshot(c.id)).version, 0);
      }
      assert.equal(await db.outboxEvent.count(), 0);
    },
  );
});
