import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import { parseDefaultRole } from '../../src/modules/roles/dtos/default-role.dto.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';

test('default role parser requires exactly roleId, UUID or explicit null', () => {
  const roleId = randomUUID();
  assert.deepEqual(parseDefaultRole({ roleId }), { roleId });
  assert.deepEqual(parseDefaultRole({ roleId: null }), { roleId: null });
  for (const body of [
    null,
    [],
    '',
    42,
    {},
    { roleId: '' },
    { roleId: false },
    { roleId: [] },
    { roleId, name: 'x' },
  ])
    assert.throws(() => parseDefaultRole(body), BadRequestError);
});

test('only the owner may set/change/clear a default role; validation precedes the write', async () => {
  for (const actor of ['owner', 'ADMINISTRATOR', 'MANAGE_ROLES', 'member', 'outsider']) {
    let writes = 0;
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () => ({ ownerId: 'owner', suspendedAt: null }),
          findRole: async () => ({ serverId: 'server' }),
          updateDefaultRole: async (_serverId: string, defaultRoleId: string | null) => {
            writes++;
            return { id: 'server', defaultRoleId };
          },
        }),
    } as unknown as RolesRepository;
    const service = new RolesService(repository);
    for (const roleId of ['first-role', 'second-role', null]) {
      const result = service.setDefaultRole('server', actor, { roleId });
      if (actor === 'owner')
        assert.deepEqual(await result, { serverId: 'server', defaultRoleId: roleId });
      else await assert.rejects(result, ForbiddenError);
    }
    assert.equal(writes, actor === 'owner' ? 3 : 0);
  }
});

test('missing resources, cross-server roles and suspension cannot update default configuration', async () => {
  for (const scenario of ['missing-server', 'missing-role', 'foreign-role', 'suspended']) {
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () =>
            scenario === 'missing-server'
              ? null
              : { ownerId: 'owner', suspendedAt: scenario === 'suspended' ? new Date() : null },
          findRole: async () => (scenario === 'missing-role' ? null : { serverId: 'foreign' }),
          updateDefaultRole: async () =>
            assert.fail('must not write on invalid resource/authorization'),
        }),
    } as unknown as RolesRepository;
    await assert.rejects(
      new RolesService(repository).setDefaultRole('server', 'owner', { roleId: 'role' }),
      scenario === 'suspended' ? ForbiddenError : NotFoundError,
    );
  }
});
