import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { Client } from 'pg';
import { config } from '../../src/config/index.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

const execute = promisify(execFile);

test('default role UUID correction preserves historical IDs, assignments and the original composite FK', async () => {
  const client = new Client({ connectionString: config.database.url });
  await client.connect();
  const schema = `default_role_compat_${randomUUID().replaceAll('-', '')}`;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const root = new URL('../../prisma/migrations/', import.meta.url);
    const target = '20261025000000_default_role_prisma_compatibility';
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name >= target) break;
      if (entry.isDirectory())
        await client.query(await readFile(new URL(`${entry.name}/migration.sql`, root), 'utf8'));
    }
    const serverId = randomUUID(),
      roleId = randomUUID(),
      membershipId = randomUUID();
    await client.query(
      'INSERT INTO "Server" (id,name,"ownerId","updatedAt") VALUES ($1,\'Historical\',$2,now())',
      [serverId, randomUUID()],
    );
    await client.query(
      'INSERT INTO "Role" (id,"serverId",name,position,permissions,"updatedAt") VALUES ($1,$2,\'Default\',0,ARRAY[\'VIEW_CHANNEL\'],now())',
      [roleId, serverId],
    );
    await client.query('INSERT INTO "Membership" (id,"serverId","userId") VALUES ($1,$2,$3)', [
      membershipId,
      serverId,
      randomUUID(),
    ]);
    await client.query('INSERT INTO "MembershipRole" ("membershipId","roleId") VALUES ($1,$2)', [
      membershipId,
      roleId,
    ]);
    await client.query('UPDATE "Server" SET "defaultRoleId"=$1 WHERE id=$2', [roleId, serverId]);
    const before = (await client.query('SELECT * FROM "Server"')).rows;
    const fk = async () =>
      (
        await client.query(
          `SELECT oid, pg_get_constraintdef(oid) AS definition FROM pg_constraint
           WHERE conrelid = '"Server"'::regclass AND conname = 'Server_defaultRoleId_id_fkey'`,
        )
      ).rows;
    const originalFk = await fk();
    assert.equal(originalFk.length, 1);
    await client.query(await readFile(new URL(`${target}/migration.sql`, root), 'utf8'));
    assert.deepEqual((await client.query('SELECT * FROM "Server"')).rows, before);
    assert.deepEqual(await fk(), originalFk);
    assert.deepEqual((await client.query('SELECT * FROM "MembershipRole"')).rows, [
      { membershipId, roleId },
    ]);
    const fresh = (
      await client.query(
        'INSERT INTO "Server" (name,"ownerId","updatedAt") VALUES (\'New\',$1,now()) RETURNING id,"defaultRoleId"',
        [randomUUID()],
      )
    ).rows[0];
    assert.match(fresh.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(fresh.defaultRoleId, null);
    await assert.rejects(
      client.query('UPDATE "Server" SET "defaultRoleId"=$1 WHERE id=$2', [roleId, fresh.id]),
      { code: '23503' },
    );
    await assert.rejects(client.query('DELETE FROM "Role" WHERE id=$1', [roleId]), {
      code: '23503',
    });
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});

test('Prisma generates Server UUIDs with the composite relation and Migrate sees no schema difference', async (t) => {
  const db = await createIsolatedPrisma(t);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const server = await db.server.create({ data: { name: 'Generated', ownerId: randomUUID() } });
  assert.match(server.id, uuid);
  const explicitId = randomUUID();
  assert.equal(
    (await db.server.create({ data: { id: explicitId, name: 'Explicit', ownerId: randomUUID() } }))
      .id,
    explicitId,
  );
  const bulk = await db.server.createManyAndReturn({
    data: [
      { name: 'Bulk A', ownerId: randomUUID() },
      { name: 'Bulk B', ownerId: randomUUID() },
    ],
  });
  for (const row of bulk) assert.match(row.id, uuid);
  assert.equal(new Set([server.id, explicitId, ...bulk.map((row) => row.id)]).size, 4);
  const nested = await db.server.create({
    data: {
      name: 'Nested',
      ownerId: randomUUID(),
      roles: { create: { name: 'Nested role', position: 0 } },
    },
    include: { roles: true },
  });
  assert.match(nested.id, uuid);
  await db.server.update({
    where: { id: nested.id },
    data: { defaultRoleId: nested.roles[0].id },
  });
  const configured = await db.server.findUniqueOrThrow({
    where: { id: nested.id },
    include: { defaultRole: true },
  });
  assert.equal(configured.defaultRole?.id, nested.roles[0].id);
  assert.equal(configured.id, nested.id);
  await db.server.update({ where: { id: nested.id }, data: { defaultRoleId: null } });
  assert.equal((await db.server.findUniqueOrThrow({ where: { id: nested.id } })).id, nested.id);

  const [{ schema }] = await db.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
  const url = new URL(config.database.url);
  url.searchParams.set('schema', schema);
  // Read-only diff against this test's schema; never generates a migration in the repo.
  // Unlike CHECKs, a missing Prisma FK relation would produce DROP CONSTRAINT here.
  const { stdout } = await execute(
    process.execPath,
    [
      fileURLToPath(new URL('../../node_modules/prisma/build/index.js', import.meta.url)),
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--script',
      '--exit-code',
    ],
    {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { ...process.env, DATABASE_URL: url.toString() },
    },
  );
  assert.match(stdout, /This is an empty migration/);
});
