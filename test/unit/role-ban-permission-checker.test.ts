import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { BanMemberRoles } from '../../src/modules/bans/ban-permission-checker.js';
import { RoleBanPermissionChecker } from '../../src/modules/bans/role-ban-permission-checker.js';

const server = { id: randomUUID(), ownerId: randomUUID() };
const role = (position: number, ...permissions: string[]) => ({ position, permissions });

const readerFor = (rolesByUser: Record<string, BanMemberRoles>) => {
  const reads: string[] = [];
  return {
    reads,
    reader: {
      findMemberRoles: async (serverId: string, userId: string) => {
        assert.equal(serverId, server.id);
        reads.push(userId);
        return rolesByUser[userId] ?? null;
      },
    },
  };
};

const checker = new RoleBanPermissionChecker();

test('the owner moderates without reading roles', async () => {
  const { reader, reads } = readerFor({});
  assert.deepEqual(await checker.canBan(server.ownerId, randomUUID(), server, reader), {
    allowed: true,
  });
  assert.equal(await checker.canListBans(server.ownerId, server, reader), true);
  assert.equal(await checker.canRevoke(server.ownerId, server, reader), true);
  assert.deepEqual(reads, []);
});

test('an administrator bans strictly below its highest role', async () => {
  const admin = randomUUID();
  const [none, lower, equal, higher, outsider] = Array.from({ length: 5 }, () => randomUUID());
  const { reader } = readerFor({
    [admin]: [role(1, 'SEND_MESSAGES'), role(5, 'ADMINISTRATOR')],
    [none]: [],
    [lower]: [role(4, 'ADMINISTRATOR'), role(2)],
    [equal]: [role(5)],
    [higher]: [role(7)],
  });
  const ban = (target: string) => checker.canBan(admin, target, server, reader);
  const denied = { allowed: false, reason: 'INSUFFICIENT_ROLE_HIERARCHY' };

  assert.deepEqual(await ban(none), { allowed: true });
  assert.deepEqual(await ban(lower), { allowed: true });
  assert.deepEqual(await ban(outsider), { allowed: true });
  assert.deepEqual(await ban(equal), denied);
  assert.deepEqual(await ban(higher), denied);
  assert.deepEqual(await ban(server.ownerId), denied);
  assert.equal(await checker.canListBans(admin, server, reader), true);
  assert.equal(await checker.canRevoke(admin, server, reader), true);
});

test('members without ADMINISTRATOR, or outside the server, cannot moderate', async () => {
  const manager = randomUUID();
  const outsider = randomUUID();
  const { reader } = readerFor({ [manager]: [role(9, 'MANAGE_ROLES', 'CREATE_INVITES')] });
  const missing = { allowed: false, reason: 'MISSING_PERMISSION' };

  for (const actor of [manager, outsider]) {
    assert.deepEqual(await checker.canBan(actor, randomUUID(), server, reader), missing);
    assert.equal(await checker.canListBans(actor, server, reader), false);
    assert.equal(await checker.canRevoke(actor, server, reader), false);
  }
});
