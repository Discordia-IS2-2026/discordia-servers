import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';

test('version migration initializes historical/future channels without changing existing overrides', async () => {
  assert.ok(process.env.DATABASE_URL, 'Use an isolated test database');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const schema = `permissions_version_${randomUUID().replaceAll('-', '')}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const root = new URL('../../prisma/migrations/', import.meta.url);
    const target = '20261023000000_channel_permissions_version';
    for (const migration of (await readdir(root)).sort()) {
      if (migration >= target) break;
      await client.query(await readFile(new URL(`${migration}/migration.sql`, root), 'utf8'));
    }
    const server = randomUUID(),
      channel = randomUUID(),
      role = randomUUID();
    await client.query(
      'INSERT INTO "Server" (id,name,"ownerId","updatedAt") VALUES ($1,$2,$3,now())',
      [server, 'Historical', randomUUID()],
    );
    await client.query(
      'INSERT INTO "Role" (id,"serverId",name,position,"updatedAt") VALUES ($1,$2,$3,0,now())',
      [role, server, 'Existing role'],
    );
    const insertChannel = (id: string) =>
      client.query(
        'INSERT INTO "Channel" (id,"serverId",name,type,position) VALUES ($1,$2,$3,\'TEXT\',0)',
        [id, server, id],
      );
    await insertChannel(channel);
    await client.query(
      'INSERT INTO "ChannelRolePermission" ("channelId","roleId","serverId","channelType",allow,deny) VALUES ($1,$2,$3,\'TEXT\',$4,$5)',
      [channel, role, server, ['VIEW_CHANNEL'], ['SEND_MESSAGES']],
    );
    const before = (await client.query('SELECT * FROM "ChannelRolePermission"')).rows;
    await client.query(await readFile(new URL(`${target}/migration.sql`, root), 'utf8'));
    assert.deepEqual((await client.query('SELECT * FROM "ChannelRolePermission"')).rows, before);
    const next = randomUUID();
    await insertChannel(next);
    assert.deepEqual(
      (await client.query('SELECT "permissionsVersion" FROM "Channel"')).rows.map(
        (r) => r.permissionsVersion,
      ),
      [0, 0],
    );
    await assert.rejects(
      client.query('UPDATE "Channel" SET "permissionsVersion" = -1 WHERE id=$1', [channel]),
      { code: '23514' },
    );
    await assert.rejects(
      client.query('UPDATE "Channel" SET "permissionsVersion" = NULL WHERE id=$1', [channel]),
      { code: '23502' },
    );
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
