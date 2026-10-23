import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';

const fixture = (
  actor: 'owner' | 'admin' | 'manager' | 'member' | 'outsider',
  targetKind = 'normal',
) => {
  const rows = [
    { id: 'upper', position: 5, permissions: [] },
    {
      id: 'authority',
      position: 4,
      permissions: [actor === 'admin' ? 'ADMINISTRATOR' : 'MANAGE_ROLES'],
    },
    { id: 'privileged', position: 3, permissions: ['CONNECT_VOICE'] },
    { id: 'default-grantable', position: 2, permissions: ['VIEW_CHANNEL'] },
    { id: 'assigned', position: 1, permissions: ['SEND_MESSAGES'] },
    { id: 'empty', position: 0, permissions: [] },
  ].map((role) => ({ ...role, serverId: 'server', name: role.id }));
  const actorMembership =
    actor === 'owner' || actor === 'outsider'
      ? null
      : {
          id: 'actor-membership',
          roles: (actor === 'member' ? [] : [rows[1]!, rows[4]!]).map((role) => ({ role })),
        };
  let target: {
    id: string;
    userId: string;
    serverId: string;
    roles: { role: (typeof rows)[number] }[];
  } | null = {
    id: targetKind === 'self' ? 'actor-membership' : 'recipient',
    userId: targetKind === 'self' ? actor : targetKind === 'owner' ? 'owner' : 'recipient-user',
    serverId: targetKind === 'foreign' ? 'other' : 'server',
    roles: (targetKind === 'superior'
      ? [rows[0]!]
      : targetKind === 'equal'
        ? [rows[1]!]
        : [rows[4]!]
    ).map((role) => ({ role })),
  };
  let reads = 0,
    writes = 0;
  const tx = {
    findServer: async (): Promise<{ ownerId: string; defaultPermissions: string[] } | null> => {
      reads++;
      return {
        ownerId: 'owner',
        defaultPermissions: ['VIEW_CHANNEL', 'ADMINISTRATOR', 'MANAGE_ROLES'],
      };
    },
    findMemberRoles: async () => {
      reads++;
      return actorMembership;
    },
    findMembership: async () => {
      reads++;
      return target;
    },
    findRole: async (id: string) => rows.find((role) => role.id === id) ?? null,
    listRoles: async () => {
      reads++;
      return rows;
    },
    assign: async () => {
      writes++;
    },
    removeAssignment: async () => {
      writes++;
    },
  };
  const service = new RolesService({
    transaction: async <T>(work: (transaction: typeof tx) => Promise<T>) => work(tx),
  } as unknown as RolesRepository);
  return {
    service,
    tx,
    rows,
    reads: () => reads,
    writes: () => writes,
    removeTarget: () => {
      target = null;
    },
  };
};

test('member role context exposes assignment state and fixed read count without writes', async () => {
  for (const actor of ['owner', 'admin', 'manager', 'member'] as const) {
    const f = fixture(actor);
    const result = await f.service.memberRoles('server', 'recipient', actor);
    assert.deepEqual([result.serverId, result.membershipId], ['server', 'recipient']);
    assert.equal(f.reads(), 4);
    assert.equal(f.writes(), 0);
    assert.deepEqual(
      result.roles.map((role) => role.roleId),
      f.rows.map((role) => role.id),
    );
    const assigned = result.roles.find((role) => role.roleId === 'assigned')!;
    const empty = result.roles.find((role) => role.roleId === 'empty')!;
    assert.equal(assigned.assigned, true);
    assert.equal(assigned.canAssign, false);
    assert.equal(assigned.canRemove, actor !== 'member');
    assert.equal(empty.assigned, false);
    assert.equal(empty.canAssign, actor !== 'member');
    assert.equal(empty.canRemove, false);
    if (actor !== 'member') {
      assert.equal(assigned.assignUnavailableReason, 'ROLE_ALREADY_ASSIGNED');
      assert.equal(empty.removeUnavailableReason, 'ROLE_NOT_ASSIGNED');
    } else
      for (const role of result.roles) {
        assert.equal(role.assignUnavailableReason, 'MISSING_MANAGE_ROLES_PERMISSION');
        assert.equal(role.removeUnavailableReason, 'MISSING_MANAGE_ROLES_PERMISSION');
      }
    const privileged = result.roles.find((role) => role.roleId === 'privileged')!;
    if (actor === 'manager')
      assert.equal(privileged.assignUnavailableReason, 'ROLE_PERMISSIONS_OUT_OF_SCOPE');
    if (actor === 'admin' || actor === 'manager') {
      for (const id of ['upper', 'authority'])
        assert.equal(
          result.roles.find((role) => role.roleId === id)!.assignUnavailableReason,
          'INSUFFICIENT_ROLE_HIERARCHY',
        );
      assert.equal(
        result.roles.find((role) => role.roleId === 'default-grantable')!.canAssign,
        true,
      );
    }
  }
});

test('recipient-aware capabilities agree with both mutations, including protected recipients and idempotence', async () => {
  for (const actor of ['owner', 'admin', 'manager', 'member'] as const) {
    for (const target of ['normal', 'self', 'owner', 'superior', 'equal']) {
      const f = fixture(actor, target);
      const result = await f.service.memberRoles('server', 'recipient', actor);
      for (const role of result.roles) {
        for (const action of ['assign', 'remove'] as const) {
          const reason =
            action === 'assign' ? role.assignUnavailableReason : role.removeUnavailableReason;
          const permitted =
            reason === null || reason === 'ROLE_ALREADY_ASSIGNED' || reason === 'ROLE_NOT_ASSIGNED';
          const before = f.writes();
          const mutation = f.service[action]('server', 'recipient', role.roleId, actor);
          if (permitted) {
            await mutation;
            assert.equal(f.writes(), before + 1);
          } else {
            await assert.rejects(mutation, ForbiddenError);
            assert.equal(f.writes(), before);
          }
        }
      }
      if (actor === 'admin' || actor === 'manager') {
        if (['self', 'owner', 'superior'].includes(target)) {
          assert.ok(
            result.roles.every(
              (role) =>
                role.assignUnavailableReason === 'TARGET_PROTECTED' &&
                role.removeUnavailableReason === 'TARGET_PROTECTED',
            ),
          );
        } else assert.equal(result.roles.find((role) => role.roleId === 'empty')!.canAssign, true);
      }
    }
  }
});

test('missing and foreign resources and outsiders are rejected before listing assignments', async () => {
  const outsider = fixture('outsider');
  await assert.rejects(
    outsider.service.memberRoles('server', 'recipient', 'outsider'),
    ForbiddenError,
  );
  assert.equal(outsider.reads(), 2);
  for (const kind of ['normal', 'foreign']) {
    const f = fixture('owner', kind);
    if (kind === 'normal') f.removeTarget();
    await assert.rejects(f.service.memberRoles('server', 'recipient', 'owner'), NotFoundError);
    assert.equal(f.reads(), 3);
  }
  const missing = fixture('owner');
  missing.tx.findServer = async () => null;
  await assert.rejects(missing.service.memberRoles('missing', 'recipient', 'owner'), NotFoundError);
});
