import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { parseListRoleMembers } from '../../src/modules/roles/dtos/list-role-members.dto.js';
import { encodeMembershipCursor } from '../../src/modules/memberships/dtos/list-members.dto.js';

test('role member parser reuses membership cursor/limits and rejects invalid parameters', () => {
  const serverId = randomUUID(),
    roleId = randomUUID();
  const parse = (query = '') => parseListRoleMembers(serverId, roleId, new URLSearchParams(query));
  assert.deepEqual(parse(), { serverId, roleId, input: { limit: 50, cursor: null } });
  for (const limit of [1, 100]) assert.equal(parse(`limit=${limit}`).input.limit, limit);
  const cursor = { id: randomUUID(), joinedAt: new Date('2026-01-01T00:00:00.000Z') };
  assert.deepEqual(parse(`cursor=${encodeMembershipCursor(cursor)}`).input.cursor, cursor);
  for (const query of [
    'limit=0',
    'limit=101',
    'limit=-1',
    'limit=1.5',
    'limit=1e2',
    'limit=',
    'limit=1&limit=2',
    'cursor=',
    'cursor=invalid',
    'cursor=x&cursor=y',
    'offset=0',
  ])
    assert.throws(() => parse(query), BadRequestError, query);
  assert.throws(
    () => parseListRoleMembers('invalid', roleId, new URLSearchParams()),
    BadRequestError,
  );
  assert.throws(
    () => parseListRoleMembers(serverId, 'invalid', new URLSearchParams()),
    BadRequestError,
  );
});

test('role auditing permits owner and assigned-role administrators/managers regardless of target hierarchy', async () => {
  for (const permission of [null, 'ADMINISTRATOR', 'MANAGE_ROLES']) {
    let reads = 0;
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () => ({
            ownerId: permission ? 'other' : 'actor',
            defaultPermissions: [],
          }),
          findMemberRoles: async () =>
            permission
              ? {
                  id: 'actor-membership',
                  roles: [{ role: { id: 'actor-role', position: 0, permissions: [permission] } }],
                }
              : null,
          findRole: async () => ({
            id: 'protected',
            serverId: 'server',
            position: 99,
            permissions: ['ADMINISTRATOR'],
          }),
          listRoleMembers: async (serverId: string, roleId: string, input: unknown) => {
            assert.equal(serverId, 'server');
            assert.equal(roleId, 'protected');
            assert.deepEqual(input, { limit: 50, cursor: null });
            reads++;
            return { rows: [], total: 0 };
          },
        }),
    } as unknown as RolesRepository;
    assert.deepEqual(
      await new RolesService(repository).listMembers('server', 'protected', 'actor', {
        limit: 50,
        cursor: null,
      }),
      {
        data: [],
        nextCursor: null,
        total: 0,
      },
    );
    assert.equal(reads, 1);
  }
});

test('role auditing rejects unauthorized actors before reading assignments; missing/cross-server roles are 404', async () => {
  for (const scenario of ['no-server', 'outsider', 'member', 'missing-role', 'foreign-role']) {
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () =>
            scenario === 'no-server'
              ? null
              : {
                  ownerId: scenario.endsWith('role') ? 'actor' : 'other',
                  // Even corrupted defaults must not confer role management authority.
                  defaultPermissions: ['ADMINISTRATOR', 'MANAGE_ROLES'],
                },
          findMemberRoles: async () => (scenario === 'member' ? { id: 'member', roles: [] } : null),
          findRole: async () => (scenario === 'missing-role' ? null : { serverId: 'elsewhere' }),
          listRoleMembers: async () => assert.fail('must authorize and validate the role first'),
        }),
    } as unknown as RolesRepository;
    await assert.rejects(
      new RolesService(repository).listMembers('server', 'role', 'actor', {
        limit: 50,
        cursor: null,
      }),
      scenario === 'member' || scenario === 'outsider' ? ForbiddenError : NotFoundError,
    );
  }
});

test('role member response uses one extra row for nextCursor and a total independent of the page', async () => {
  const joinedAt = new Date('2026-01-01T00:00:00.000Z');
  const rows = Array.from({ length: 3 }, () => ({
    id: randomUUID(),
    userId: randomUUID(),
    joinedAt,
  }));
  const repository = {
    transaction: async <T>(work: (tx: object) => Promise<T>) =>
      work({
        findServer: async () => ({ ownerId: 'actor', defaultPermissions: [] }),
        findMemberRoles: async () => null,
        findRole: async () => ({ serverId: 'server' }),
        listRoleMembers: async () => ({ rows, total: 20 }),
      }),
  } as unknown as RolesRepository;
  const result = await new RolesService(repository).listMembers('server', 'role', 'actor', {
    limit: 2,
    cursor: null,
  });
  assert.equal(result.total, 20);
  assert.deepEqual(
    result.data.map((row) => row.membershipId),
    rows.slice(0, 2).map((row) => row.id),
  );
  const firstMember = result.data[0];
  const lastPageRow = rows[1];
  assert.ok(firstMember);
  assert.ok(lastPageRow);
  assert.equal(firstMember.joinedAt, joinedAt.toISOString());
  assert.equal(result.nextCursor, encodeMembershipCursor(lastPageRow));
});
