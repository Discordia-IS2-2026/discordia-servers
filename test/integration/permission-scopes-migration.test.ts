import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
// Freeze the catalog at this historical migration, independently of later additions.
const VALID_PERMISSIONS = [
  'ADMINISTRATOR',
  'VIEW_CHANNEL',
  'SEND_MESSAGES',
  'CONNECT_VOICE',
  'MENTION_ROLES',
  'MENTION_EVERYONE',
];

test('permission scope migration preserves mentions and memberships and enforces SQL integrity', async () => {
  assert.ok(process.env.DATABASE_URL, 'Configure an isolated PostgreSQL test database explicitly');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const schema = `permission_scopes_${randomUUID().replaceAll('-', '')}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const migrations = new URL('../../prisma/migrations/', import.meta.url);
    const target = '20261020000000_scope_channel_and_default_permissions';
    for (const directory of (await readdir(migrations)).sort()) {
      if (directory >= target) break;
      await client.query(await readFile(new URL(`${directory}/migration.sql`, migrations), 'utf8'));
    }
    const serverId = randomUUID();
    const validServerId = randomUUID();
    const ordinaryDefaults = [
      'MENTION_EVERYONE',
      'VIEW_CHANNEL',
      'MENTION_ROLES',
      'SEND_MESSAGES',
      'CONNECT_VOICE',
    ];
    for (const [id, defaults] of [
      [serverId, ['ADMINISTRATOR', ...ordinaryDefaults, 'ADMINISTRATOR']],
      [validServerId, ordinaryDefaults],
    ] as const) {
      await client.query(
        'INSERT INTO "Server" (id,name,"ownerId","defaultPermissions","updatedAt") VALUES ($1,$2,$3,$4,now())',
        [id, 'Historical fixture', randomUUID(), defaults],
      );
    }
    const expected: { channelId: string; roleId: string; allow: string[]; deny: string[] }[] = [];
    const channelIds: string[] = [];
    for (const type of ['TEXT', 'VOICE']) {
      const channelId = randomUUID();
      channelIds.push(channelId);
      await client.query(
        'INSERT INTO "Channel" (id,"serverId",name,type,position) VALUES ($1,$2,$3,$4,0)',
        [channelId, serverId, type, type],
      );
      const correct = type === 'TEXT' ? 'SEND_MESSAGES' : 'CONNECT_VOICE';
      const wrong = type === 'TEXT' ? 'CONNECT_VOICE' : 'SEND_MESSAGES';
      const cases = [
        { allow: [wrong], deny: [], afterAllow: [correct], afterDeny: [] },
        { allow: [], deny: [wrong], afterAllow: [], afterDeny: [correct] },
        { allow: [wrong], deny: [correct], afterAllow: [], afterDeny: [correct] },
        { allow: [correct], deny: [wrong], afterAllow: [correct], afterDeny: [] },
        { allow: [wrong, correct], deny: [], afterAllow: [correct], afterDeny: [] },
        { allow: [], deny: [wrong, correct], afterAllow: [], afterDeny: [correct] },
        { allow: [wrong, wrong], deny: [], afterAllow: [correct], afterDeny: [] },
        { allow: [], deny: [wrong, wrong], afterAllow: [], afterDeny: [correct] },
        { allow: ['ADMINISTRATOR'], deny: [], afterAllow: [], afterDeny: [] },
        { allow: [], deny: ['ADMINISTRATOR'], afterAllow: [], afterDeny: [] },
        {
          allow: ['VIEW_CHANNEL', correct],
          deny: [],
          afterAllow: ['VIEW_CHANNEL', correct],
          afterDeny: [],
        },
        {
          allow: [],
          deny: ['VIEW_CHANNEL', correct],
          afterAllow: [],
          afterDeny: ['VIEW_CHANNEL', correct],
        },
        {
          allow: ['VIEW_CHANNEL', 'MENTION_ROLES'],
          deny: ['MENTION_EVERYONE'],
          afterAllow: type === 'TEXT' ? ['VIEW_CHANNEL', 'MENTION_ROLES'] : ['VIEW_CHANNEL'],
          afterDeny: type === 'TEXT' ? ['MENTION_EVERYONE'] : [],
        },
        { allow: [], deny: [], afterAllow: [], afterDeny: [] },
      ];
      for (const input of cases) {
        const roleId = randomUUID();
        await client.query(
          'INSERT INTO "Role" (id,"serverId",name,position,permissions,"updatedAt") VALUES ($1,$2,$3,0,$4,now())',
          [roleId, serverId, roleId, [...VALID_PERMISSIONS]],
        );
        await client.query(
          'INSERT INTO "ChannelRolePermission" ("channelId","roleId","serverId",allow,deny) VALUES ($1,$2,$3,$4,$5)',
          [channelId, roleId, serverId, input.allow, input.deny],
        );
        expected.push({ channelId, roleId, allow: input.afterAllow, deny: input.afterDeny });
      }
    }
    const membershipId = randomUUID();
    await client.query('INSERT INTO "Membership" (id,"serverId","userId") VALUES ($1,$2,$3)', [
      membershipId,
      serverId,
      randomUUID(),
    ]);
    await client.query('INSERT INTO "MembershipRole" ("membershipId","roleId") VALUES ($1,$2)', [
      membershipId,
      expected[0]!.roleId,
    ]);
    const snapshots = new Map<string, unknown[]>();
    for (const table of ['Role', 'Membership', 'MembershipRole'])
      snapshots.set(table, (await client.query(`SELECT * FROM "${table}"`)).rows);
    const validServer = (await client.query('SELECT * FROM "Server" WHERE id=$1', [validServerId]))
      .rows[0];
    await client.query(await readFile(new URL(`${target}/migration.sql`, migrations), 'utf8'));
    assert.deepEqual(
      (await client.query('SELECT "defaultPermissions" FROM "Server" WHERE id=$1', [serverId]))
        .rows[0].defaultPermissions,
      ordinaryDefaults,
    );
    assert.deepEqual(
      (await client.query('SELECT * FROM "Server" WHERE id=$1', [validServerId])).rows[0],
      validServer,
    );
    for (const table of snapshots.keys())
      assert.deepEqual((await client.query(`SELECT * FROM "${table}"`)).rows, snapshots.get(table));
    for (const row of expected) {
      assert.deepEqual(
        (
          await client.query(
            'SELECT "channelId","roleId",allow,deny FROM "ChannelRolePermission" WHERE "channelId"=$1 AND "roleId"=$2',
            [row.channelId, row.roleId],
          )
        ).rows[0],
        row,
      );
      assert.equal(
        row.allow.some((permission) => row.deny.includes(permission)),
        false,
      );
      assert.equal(new Set(row.allow).size, row.allow.length);
      assert.equal(new Set(row.deny).size, row.deny.length);
    }
    await assert.rejects(
      client.query('UPDATE "Server" SET "defaultPermissions"=$1 WHERE id=$2', [
        ['VIEW_CHANNEL', 'ADMINISTRATOR'],
        serverId,
      ]),
      { code: '23514' },
    );
    // The base role catalog, including ADMINISTRATOR and both mention permissions, is unchanged.
    await client.query('UPDATE "Role" SET permissions=$1 WHERE id=$2', [
      [...VALID_PERMISSIONS],
      expected[0]!.roleId,
    ]);
    for (const [index, type] of ['TEXT', 'VOICE'].entries()) {
      const channelId = channelIds[index]!;
      const row = expected.find((item) => item.channelId === channelId)!;
      const invalid =
        type === 'TEXT'
          ? ['ADMINISTRATOR', 'CONNECT_VOICE', 'UNKNOWN']
          : ['ADMINISTRATOR', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'UNKNOWN'];
      for (const permission of invalid) {
        for (const field of ['allow', 'deny'])
          await assert.rejects(
            client.query(
              `UPDATE "ChannelRolePermission" SET "${field}"=$1 WHERE "channelId"=$2 AND "roleId"=$3`,
              [[permission], channelId, row.roleId],
            ),
            { code: '23514' },
          );
        await assert.rejects(
          client.query(
            'INSERT INTO "ChannelRolePermission" ("channelId","roleId","serverId","channelType",allow) VALUES ($1,$2,$3,$4,$5)',
            [
              channelId,
              expected.find((item) => item.channelId !== channelId)!.roleId,
              serverId,
              type,
              [permission],
            ],
          ),
          { code: '23514' },
        );
      }
      await assert.rejects(
        client.query(
          'UPDATE "ChannelRolePermission" SET allow=$1,deny=$1 WHERE "channelId"=$2 AND "roleId"=$3',
          [['VIEW_CHANNEL'], channelId, row.roleId],
        ),
        { code: '23514' },
      );
      await assert.rejects(
        client.query('UPDATE "Channel" SET type=$1 WHERE id=$2', [
          type === 'TEXT' ? 'VOICE' : 'TEXT',
          channelId,
        ]),
        { code: '23514' },
      );
      const emptyRow = expected.find(
        (item) => item.channelId === channelId && !item.allow.length && !item.deny.length,
      )!;
      await assert.rejects(
        client.query(
          'UPDATE "ChannelRolePermission" SET "channelType"=$1 WHERE "channelId"=$2 AND "roleId"=$3',
          [type === 'TEXT' ? 'VOICE' : 'TEXT', channelId, emptyRow.roleId],
        ),
        { code: '23503' },
      );
    }
    await client.query('UPDATE "ChannelRolePermission" SET allow=$1,deny=$2 WHERE "channelId"=$3', [
      ['VIEW_CHANNEL'],
      [],
      channelIds[0],
    ]);
    await client.query('UPDATE "Channel" SET type=$1 WHERE id=$2', ['VOICE', channelIds[0]]);
    assert.deepEqual(
      (
        await client.query(
          'SELECT DISTINCT "channelType" FROM "ChannelRolePermission" WHERE "channelId"=$1',
          [channelIds[0]],
        )
      ).rows,
      [{ channelType: 'VOICE' }],
    );
    // Direct concurrent SQL must not bypass the FK even with a stale snapshot.
    for (const isolation of ['READ COMMITTED', 'REPEATABLE READ']) {
      const channelId = randomUUID();
      await client.query(
        'INSERT INTO "Channel" (id,"serverId",name,type,position) VALUES ($1,$2,$3,$4,0)',
        [channelId, serverId, isolation, 'TEXT'],
      );
      const writer = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await writer.connect();
      try {
        await writer.query(`SET search_path TO "${schema}"`);
        await writer.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        await writer.query('SELECT type FROM "Channel" WHERE id=$1', [channelId]);
        await client.query('BEGIN');
        await client.query('UPDATE "Channel" SET type=$1 WHERE id=$2', ['VOICE', channelId]);
        const insertion = writer
          .query(
            'INSERT INTO "ChannelRolePermission" ("channelId","roleId","serverId","channelType",allow) VALUES ($1,$2,$3,$4,$5)',
            [channelId, expected[0]!.roleId, serverId, 'TEXT', ['SEND_MESSAGES']],
          )
          .then(
            () => null,
            (error: { code: string }) => error,
          );
        await client.query('COMMIT');
        const error = await insertion;
        assert.ok(error && ['23503', '40001'].includes(error.code));
      } finally {
        await writer.query('ROLLBACK');
        await writer.end();
      }
    }
  } finally {
    await client.query('ROLLBACK');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
