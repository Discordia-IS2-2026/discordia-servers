import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { Permission } from '../../src/modules/roles/permissions.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';

test('editing role permissions authorizes from current assignments and protects the own role', async (t) => {
  const cases: {
    name: string;
    owner?: boolean;
    roles?: { id: string; permissions: string[] }[];
    missingServer?: boolean;
    missingRole?: boolean;
    foreignRole?: boolean;
    next: Permission[];
    error?: typeof ForbiddenError | typeof NotFoundError;
  }[] = [
    { name: 'owner without membership replaces permissions with empty set', owner: true, next: [] },
    {
      name: 'administrator from another role can edit',
      roles: [{ id: 'other', permissions: ['ADMINISTRATOR'] }],
      next: ['CONNECT_VOICE'],
    },
    {
      name: 'ordinary member is denied',
      roles: [{ id: 'other', permissions: ['VIEW_CHANNEL'] }],
      next: [],
      error: ForbiddenError,
    },
    { name: 'nonmember is denied', next: [], error: ForbiddenError },
    { name: 'missing server', missingServer: true, next: [], error: NotFoundError },
    { name: 'missing role', owner: true, missingRole: true, next: [], error: NotFoundError },
    { name: 'foreign role', owner: true, foreignRole: true, next: [], error: NotFoundError },
    {
      name: 'owner cannot remove administrator from own assigned role',
      owner: true,
      roles: [{ id: 'role', permissions: ['ADMINISTRATOR'] }],
      next: [],
      error: ForbiddenError,
    },
    {
      name: 'administrator cannot remove it from own role even with another admin role',
      roles: [
        { id: 'role', permissions: ['ADMINISTRATOR'] },
        { id: 'other', permissions: ['ADMINISTRATOR'] },
      ],
      next: [],
      error: ForbiddenError,
    },
    {
      name: 'administrator cannot edit its own highest role even keeping ADMINISTRATOR',
      roles: [{ id: 'role', permissions: ['ADMINISTRATOR'] }],
      next: ['ADMINISTRATOR', 'VIEW_CHANNEL'],
      error: ForbiddenError,
    },
    { name: 'owner may remove administrator from an unassigned role', owner: true, next: [] },
    {
      name: 'administrator may edit own non-admin role',
      roles: [
        { id: 'role', permissions: ['VIEW_CHANNEL'] },
        { id: 'other', permissions: ['ADMINISTRATOR'] },
      ],
      next: [],
    },
  ];
  for (const scenario of cases)
    await t.test(scenario.name, async () => {
      const calls: string[] = [];
      const ownRole = scenario.roles?.find((role) => role.id === 'role');
      const role = {
        id: 'role',
        serverId: scenario.foreignRole ? 'foreign' : 'server',
        name: 'Role',
        position: 0,
        permissions: ownRole?.permissions ?? ['ADMINISTRATOR', 'SEND_MESSAGES'],
        createdAt: new Date(0),
        updatedAt: new Date(0),
      };
      const repository = {
        transaction: async <T>(work: (tx: object) => Promise<T>) =>
          work({
            findServer: async () => {
              calls.push('server');
              return scenario.missingServer
                ? null
                : { ownerId: scenario.owner ? 'actor' : 'other' };
            },
            findMemberRoles: async (serverId: string, userId: string) => {
              calls.push('member roles');
              assert.deepEqual([serverId, userId], ['server', 'actor']);
              return scenario.roles
                ? {
                    id: 'actor-membership',
                    roles: scenario.roles.map((assigned) => ({
                      role: { ...assigned, position: assigned.id === 'role' ? 0 : 2 },
                    })),
                  }
                : null;
            },
            findRole: async (id: string) => {
              calls.push('role');
              assert.equal(id, 'role');
              return scenario.missingRole ? null : role;
            },
            updatePermissions: async (id: string, permissions: string[]) => {
              calls.push('write');
              assert.equal(id, 'role');
              assert.deepEqual(permissions, scenario.next);
              return { ...role, permissions, updatedAt: new Date(1000) };
            },
          }),
      } as unknown as RolesRepository;
      const result = new RolesService(repository).updatePermissions('server', 'role', 'actor', {
        permissions: scenario.next,
      });
      if (scenario.error) {
        await assert.rejects(result, scenario.error);
        assert.equal(calls.includes('write'), false);
        if (scenario.missingServer) assert.deepEqual(calls, ['server']);
        if (!scenario.owner && !scenario.roles && !scenario.missingServer)
          assert.deepEqual(calls, ['server', 'member roles']);
      } else {
        const response = await result;
        assert.deepEqual(response.permissions, scenario.next);
        assert.equal(response.updatedAt, new Date(1000).toISOString());
        assert.deepEqual(calls, ['server', 'member roles', 'role', 'write']);
      }
    });
});
