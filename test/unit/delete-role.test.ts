import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';

const fixture = (actor = 'owner', permissions: string[] = [], position = 0) => {
  const calls: string[] = [];
  const server = { ownerId: 'owner', defaultRoleId: null as string | null, defaultPermissions: [] };
  const role = { id: 'role', serverId: 'server', position, permissions };
  const tx = {
    findServer: async () => server,
    findMemberRoles: async () =>
      actor === 'outsider'
        ? null
        : {
            id: 'actor-membership',
            roles: [
              {
                role: {
                  id: 'actor-role',
                  position: 2,
                  permissions: actor === 'owner' || actor === 'member' ? [] : [actor],
                },
              },
            ],
          },
    findRole: async () => role,
    findChannelsWithRoleOverrides: async () => [{ id: 'channel', permissionsVersion: 3 }],
    advanceChannelPermissionsVersions: async (serverId: string, ids: readonly string[]) => {
      assert.equal(serverId, 'server');
      assert.deepEqual(ids, ['channel']);
      calls.push('version');
      return { count: 1 };
    },
    deleteRole: async () => {
      calls.push('delete');
      return { count: 1 };
    },
    closePositionGap: async (serverId: string, from: number) => {
      assert.equal(serverId, 'server');
      assert.equal(from, position);
      calls.push('compact');
      return { count: 1 };
    },
  };
  const service = new RolesService({
    transaction: async (work: (tx: unknown) => unknown) => work(tx),
  } as unknown as RolesRepository);
  return { service, tx, server, calls, role };
};

test('delete authorizes owner/admin/manager and versions before cascade and compaction', async () => {
  for (const actor of ['owner', 'ADMINISTRATOR', 'MANAGE_ROLES']) {
    const f = fixture(actor);
    await f.service.delete('server', 'role', actor);
    assert.deepEqual(f.calls, ['version', 'delete', 'compact']);
  }
  const f = fixture();
  f.tx.findChannelsWithRoleOverrides = async () => [];
  await f.service.delete('server', 'role', 'owner');
  assert.deepEqual(f.calls, ['delete', 'compact']);
});

test('delete rejects missing authority, protected hierarchy and manager permissions outside scope without writes', async () => {
  for (const actor of ['member', 'outsider', 'ADMINISTRATOR', 'MANAGE_ROLES']) {
    for (const position of actor === 'member' || actor === 'outsider' ? [0] : [2, 3]) {
      const f = fixture(actor, [], position);
      await assert.rejects(f.service.delete('server', 'role', actor), ForbiddenError);
      assert.deepEqual(f.calls, []);
    }
  }
  const f = fixture('MANAGE_ROLES', ['ADMINISTRATOR']);
  await assert.rejects(f.service.delete('server', 'role', 'MANAGE_ROLES'), ForbiddenError);
  assert.deepEqual(f.calls, []);
});

test('default role and exhausted channel version produce stable conflicts before any write', async () => {
  for (const scenario of ['default', 'exhausted']) {
    const f = fixture();
    if (scenario === 'default') f.server.defaultRoleId = 'role';
    else
      f.tx.findChannelsWithRoleOverrides = async () => [
        { id: 'channel', permissionsVersion: 2147483647 },
      ];
    await assert.rejects(
      f.service.delete('server', 'role', 'owner'),
      (error: unknown) =>
        error instanceof ConflictError &&
        error.code ===
          (scenario === 'default'
            ? 'DEFAULT_ROLE_CANNOT_BE_DELETED'
            : 'CHANNEL_PERMISSIONS_VERSION_EXHAUSTED'),
    );
    assert.deepEqual(f.calls, []);
  }
});

test('delete validates missing/foreign resources and does not compact a missing deletion', async () => {
  for (const scenario of ['server', 'role', 'foreign', 'deleted']) {
    const f = fixture();
    if (scenario === 'server') f.tx.findServer = async () => null!;
    if (scenario === 'role') f.tx.findRole = async () => null!;
    if (scenario === 'foreign') f.role.serverId = 'foreign';
    if (scenario === 'deleted') f.tx.deleteRole = async () => ({ count: 0 });
    await assert.rejects(f.service.delete('server', 'role', 'owner'), NotFoundError);
    assert.equal(f.calls.includes('compact'), false);
  }
});
