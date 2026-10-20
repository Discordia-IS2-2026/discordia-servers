import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';

test('role hierarchy migration normalizes ties and gaps and defers uniqueness for permutations', async () => {
  assert.ok(process.env.DATABASE_URL, 'Use an isolated database explicitly');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const schema = `role_hierarchy_${randomUUID().replaceAll('-', '')}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const migrations = new URL('../../prisma/migrations/', import.meta.url);
    const target = '20261021000000_role_hierarchy';
    for (const entry of (await readdir(migrations)).sort()) {
      if (entry >= target) break;
      await client.query(await readFile(new URL(`${entry}/migration.sql`, migrations), 'utf8'));
    }
    const serverIds = [randomUUID(), randomUUID()];
    for (const serverId of serverIds)
      await client.query(
        'INSERT INTO "Server" (id,name,"ownerId","updatedAt") VALUES ($1,$2,$3,now())',
        [serverId, 'Hierarchy migration', randomUUID()],
      );
    const ids = [1, 2, 3, 4, 5, 6].map(
      (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    );
    const positions = [7, -3, 7, 99, 42, 42];
    for (const [index, id] of ids.entries())
      await client.query(
        'INSERT INTO "Role" (id,"serverId",name,position,permissions,"updatedAt") VALUES ($1,$2,$3,$4,$5,now())',
        [id, serverIds[index < 4 ? 0 : 1], id, positions[index], ['VIEW_CHANNEL', 'MENTION_ROLES']],
      );
    const before = (await client.query('SELECT * FROM "Role" ORDER BY id')).rows;
    const membershipId = randomUUID();
    await client.query('INSERT INTO "Membership" (id,"serverId","userId") VALUES ($1,$2,$3)', [
      membershipId,
      serverIds[0],
      randomUUID(),
    ]);
    await client.query('INSERT INTO "MembershipRole" ("membershipId","roleId") VALUES ($1,$2)', [
      membershipId,
      ids[0],
    ]);
    const assignments = (await client.query('SELECT * FROM "MembershipRole"')).rows;
    await client.query(await readFile(new URL(`${target}/migration.sql`, migrations), 'utf8'));
    const after = (await client.query('SELECT * FROM "Role" ORDER BY id')).rows;
    assert.deepEqual(
      after.map((row) => row.position),
      [1, 0, 2, 3, 0, 1],
    );
    assert.deepEqual(
      after.map((row) => ({ ...row, position: 0 })),
      before.map((row) => ({ ...row, position: 0 })),
    );
    assert.deepEqual((await client.query('SELECT * FROM "MembershipRole"')).rows, assignments);
    const constraint = (
      await client.query(
        "SELECT condeferrable, condeferred FROM pg_constraint WHERE conrelid='\"Role\"'::regclass AND conname='Role_serverId_position_key'",
      )
    ).rows[0];
    assert.deepEqual(constraint, { condeferrable: true, condeferred: true });
    await assert.rejects(client.query('UPDATE "Role" SET position=-1 WHERE id=$1', [ids[0]]), {
      code: '23514',
    });
    await assert.rejects(client.query('UPDATE "Role" SET position=0 WHERE id=$1', [ids[0]]), {
      code: '23505',
    });
    await client.query('BEGIN');
    await client.query('UPDATE "Role" SET position=0 WHERE id=$1', [ids[0]]);
    await client.query('UPDATE "Role" SET position=1 WHERE id=$1', [ids[1]]);
    await client.query('COMMIT');
    assert.deepEqual(
      (
        await client.query('SELECT position FROM "Role" WHERE "serverId"=$1 ORDER BY position', [
          serverIds[0],
        ])
      ).rows.map((row) => row.position),
      [0, 1, 2, 3],
    );
    await client.query('BEGIN');
    await client.query('UPDATE "Role" SET position=0 WHERE id=$1', [ids[2]]);
    await assert.rejects(client.query('COMMIT'), { code: '23505' });
    assert.equal(
      (await client.query('SELECT position FROM "Role" WHERE id=$1', [ids[2]])).rows[0].position,
      2,
    );
  } finally {
    await client.query('ROLLBACK');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
