import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { DEFAULT_ROLE_PERMISSIONS, RolesService } from '../../src/modules/roles/roles.service.js';

test('RolesService authorizes before reading positions or writing', async () => {
  for (const server of [null, { ownerId: 'other' }]) {
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () => server,
          findMemberRoles: async () => null,
          maxPosition: async () => assert.fail('must authorize first'),
          create: async () => assert.fail('must authorize first'),
        }),
    } as unknown as RolesRepository;
    await assert.rejects(
      new RolesService(repository).create('server', 'owner', { name: 'Role' }),
      server ? ForbiddenError : NotFoundError,
    );
  }
});

test('RolesService appends after max position and prevents integer overflow', async () => {
  for (const max of [null, 7, 2147483647]) {
    let writes = 0;
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () => ({ ownerId: 'owner' }),
          findMemberRoles: async () => null,
          maxPosition: async (serverId: string) => {
            assert.equal(serverId, 'server');
            return max;
          },
          create: async (
            serverId: string,
            name: string,
            position: number,
            permissions: readonly string[],
          ) => {
            writes++;
            assert.equal(serverId, 'server');
            assert.equal(name, 'Role');
            assert.equal(position, (max ?? -1) + 1);
            assert.deepEqual(permissions, DEFAULT_ROLE_PERMISSIONS);
            return {
              id: 'role',
              serverId,
              name,
              position,
              permissions: [...permissions],
              createdAt: new Date(0),
              updatedAt: new Date(0),
            };
          },
        }),
    } as unknown as RolesRepository;
    const creation = new RolesService(repository).create('server', 'owner', { name: 'Role' });
    if (max === 2147483647) {
      await assert.rejects(creation, ConflictError);
      assert.equal(writes, 0);
    } else {
      const response = await creation;
      assert.equal(writes, 1);
      assert.deepEqual(response.permissions, []);
      assert.equal(response.createdAt, new Date(0).toISOString());
      assert.equal(response.updatedAt, response.createdAt);
    }
  }
});
