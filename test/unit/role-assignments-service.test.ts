import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';

test('role assignment services validate before writing', async () => {
  for (const action of ['assign', 'remove'] as const) {
    for (const failure of [
      'server',
      'owner',
      'membership',
      'foreign membership',
      'role',
      'foreign role',
      null,
    ]) {
      const calls: string[] = [];
      const repository = {
        transaction: async <T>(work: (tx: object) => Promise<T>) =>
          work({
            findServer: async () => {
              calls.push('server');
              return failure === 'server'
                ? null
                : { ownerId: failure === 'owner' ? 'other' : 'owner' };
            },
            findMembership: async (id: string) => {
              calls.push('membership');
              assert.equal(id, 'membership');
              return failure === 'membership'
                ? null
                : { serverId: failure === 'foreign membership' ? 'other' : 'server' };
            },
            findMemberRoles: async () => null,
            findRole: async (id: string) => {
              calls.push('role');
              assert.equal(id, 'role');
              return failure === 'role'
                ? null
                : { serverId: failure === 'foreign role' ? 'other' : 'server' };
            },
            assign: async (membershipId: string, roleId: string) => {
              calls.push('write');
              assert.deepEqual([membershipId, roleId], ['membership', 'role']);
            },
            removeAssignment: async (membershipId: string, roleId: string) => {
              calls.push('write');
              assert.deepEqual([membershipId, roleId], ['membership', 'role']);
            },
          }),
      } as unknown as RolesRepository;
      const result = new RolesService(repository)[action]('server', 'membership', 'role', 'owner');
      if (failure === null) {
        assert.equal(await result, undefined);
        assert.deepEqual(calls, ['server', 'membership', 'role', 'write']);
      } else {
        await assert.rejects(result, failure === 'owner' ? ForbiddenError : NotFoundError);
        const expected = ['server'];
        if (!['server', 'owner'].includes(failure)) expected.push('membership');
        if (['role', 'foreign role'].includes(failure)) expected.push('role');
        assert.deepEqual(calls, expected);
      }
    }
  }
});
