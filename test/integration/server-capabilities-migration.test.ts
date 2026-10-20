import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';

test('capability migration preserves historical defaults, role permissions, assignments and channel scopes', async () => {
  assert.ok(process.env.DATABASE_URL, 'Use an isolated test database explicitly');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const schema = `capabilities_${randomUUID().replaceAll('-', '')}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const migrations = new URL('../../prisma/migrations/', import.meta.url);
    const target = '20261022000000_manage_roles_create_invites';
    for (const entry of (await readdir(migrations)).sort()) {
      if (entry >= target) break;
      await client.query(await readFile(new URL(`${entry}/migration.sql`, migrations), 'utf8'));
    }
    const serverId = randomUUID(),
      roleId = randomUUID(),
      memberId = randomUUID(),
      channelId = randomUUID();
    await client.query(
      'INSERT INTO "Server" (id,name,"ownerId","defaultPermissions","updatedAt") VALUES ($1,$2,$3,$4,now())',
      [serverId, 'Migration', randomUUID(), ['MENTION_EVERYONE', 'VIEW_CHANNEL']],
    );
    await client.query(
      'INSERT INTO "Role" (id,"serverId",name,position,permissions,"updatedAt") VALUES ($1,$2,$3,0,$4,now())',
      [roleId, serverId, 'Legacy', ['ADMINISTRATOR', 'MENTION_ROLES']],
    );
    await client.query('INSERT INTO "Membership" (id,"serverId","userId") VALUES ($1,$2,$3)', [
      memberId,
      serverId,
      randomUUID(),
    ]);
    await client.query('INSERT INTO "MembershipRole" ("membershipId","roleId") VALUES ($1,$2)', [
      memberId,
      roleId,
    ]);
    await client.query(
      'INSERT INTO "Channel" (id,"serverId",name,type,position) VALUES ($1,$2,$3,\'TEXT\',0)',
      [channelId, serverId, 'general'],
    );
    await client.query(
      'INSERT INTO "ChannelRolePermission" ("channelId","roleId","serverId","channelType",allow,deny) VALUES ($1,$2,$3,\'TEXT\',$4,$5)',
      [channelId, roleId, serverId, ['VIEW_CHANNEL'], ['MENTION_ROLES']],
    );
    const tables = [
      'Server',
      'Role',
      'Membership',
      'MembershipRole',
      'Channel',
      'ChannelRolePermission',
    ];
    const snapshots = new Map<string, unknown[]>();
    for (const table of tables)
      snapshots.set(table, (await client.query(`SELECT * FROM "${table}"`)).rows);
    await client.query(await readFile(new URL(`${target}/migration.sql`, migrations), 'utf8'));
    for (const table of tables)
      assert.deepEqual((await client.query(`SELECT * FROM "${table}"`)).rows, snapshots.get(table));
    await client.query('UPDATE "Role" SET permissions=$1 WHERE id=$2', [
      ['ADMINISTRATOR', 'MANAGE_ROLES', 'CREATE_INVITES'],
      roleId,
    ]);
    await client.query('UPDATE "Server" SET "defaultPermissions"=$1 WHERE id=$2', [
      ['CREATE_INVITES', 'MENTION_ROLES'],
      serverId,
    ]);
    for (const permissions of [['MANAGE_ROLES'], ['ADMINISTRATOR'], ['UNKNOWN']])
      await assert.rejects(
        client.query('UPDATE "Server" SET "defaultPermissions"=$1 WHERE id=$2', [
          permissions,
          serverId,
        ]),
        { code: '23514' },
      );
    for (const permission of ['MANAGE_ROLES', 'CREATE_INVITES', 'ADMINISTRATOR', 'CONNECT_VOICE'])
      await assert.rejects(
        client.query('UPDATE "ChannelRolePermission" SET allow=$1 WHERE "channelId"=$2', [
          [permission],
          channelId,
        ]),
        { code: '23514' },
      );
    await assert.rejects(
      client.query('UPDATE "Channel" SET type=\'VOICE\' WHERE id=$1', [channelId]),
      { code: '23514' },
    );
    await client.query('DELETE FROM "Role" WHERE id=$1', [roleId]);
    assert.equal((await client.query('SELECT * FROM "MembershipRole"')).rowCount, 0);
    assert.equal((await client.query('SELECT * FROM "ChannelRolePermission"')).rowCount, 0);
  } finally {
    await client.query('ROLLBACK');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
