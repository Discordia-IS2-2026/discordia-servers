import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { Client } from 'pg';
import { config } from '../../src/config/index.js';

const target = '20261029000000_add_server_banner';
const root = new URL('../../prisma/migrations/', import.meta.url);
const sql = (file: string) => readFile(new URL(`${target}/${file}`, root), 'utf8');

test('add_server_banner applies over existing rows and reverts cleanly', async () => {
  const client = new Client({ connectionString: config.database.url });
  await client.connect();
  const schema = `server_banner_${randomUUID().replaceAll('-', '')}`;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name >= target) break;
      if (entry.isDirectory())
        await client.query(await readFile(new URL(`${entry.name}/migration.sql`, root), 'utf8'));
    }
    const serverId = randomUUID();
    await client.query(
      `INSERT INTO "Server" (id, name, "iconUrl", "ownerId", "updatedAt")
       VALUES ($1, 'Historical', 'https://media/icon.png', $2, now())`,
      [serverId, randomUUID()],
    );
    const before = (await client.query('SELECT * FROM "Server"')).rows;
    const bannerColumn = async () =>
      (
        await client.query(
          `SELECT data_type, is_nullable, column_default FROM information_schema.columns
           WHERE table_schema = $1 AND table_name = 'Server' AND column_name = 'bannerUrl'`,
          [schema],
        )
      ).rows;

    await client.query(await sql('migration.sql'));
    assert.deepEqual(await bannerColumn(), [
      { data_type: 'text', is_nullable: 'YES', column_default: null },
    ]);
    const migrated = (await client.query('SELECT * FROM "Server"')).rows;
    assert.deepEqual(migrated, [{ ...before[0], bannerUrl: null }]);
    await client.query('UPDATE "Server" SET "bannerUrl" = $1 WHERE id = $2', [
      'https://media/server_banner/x.png',
      serverId,
    ]);

    await client.query(await sql('down.sql'));
    assert.deepEqual(await bannerColumn(), []);
    assert.deepEqual((await client.query('SELECT * FROM "Server"')).rows, before);

    // Reapplying after a revert works: the migration has no hidden leftovers.
    await client.query(await sql('migration.sql'));
    assert.equal((await bannerColumn()).length, 1);
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
