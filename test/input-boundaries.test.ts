import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const channelId = '33333333-3333-4333-8333-333333333333';
const channelsPath = `/servers/${serverId}/channels`;

interface InvalidInput {
  label: string;
  value: unknown;
}

const invalidNames: InvalidInput[] = [
  { label: 'null', value: null },
  { label: 'empty', value: '' },
  { label: 'tabs and line breaks', value: '\t\r\n' },
  { label: 'Unicode whitespace only', value: '\u00a0\u2003\u3000' },
  { label: 'boolean', value: false },
  { label: 'number', value: 123 },
  { label: 'array', value: ['general'] },
  { label: 'object', value: { name: 'general' } },
  { label: 'above maximum length', value: 'x'.repeat(101) },
];

test('invalid HTTP input uses Problem Details and never accesses persistence', async (t) => {
  let databaseCalls = 0;
  const db = {
    $transaction: async () => {
      databaseCalls++;
      throw new Error('invalid requests must not access persistence');
    },
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const rejects = async (method: string, path: string, body: unknown, detail: string) => {
    const before = databaseCalls;
    const response = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-user-id': userId },
      body: JSON.stringify(body),
    });
    try {
      await assertProblemDetails(response, { status: 400, detail, instance: path });
      assert.equal(databaseCalls, before);
    } catch (cause) {
      throw new Error(`${method} ${path}: invalid input ${JSON.stringify(body)}`, { cause });
    }
  };

  for (const [method, path, validFields] of [
    ['POST', '/servers', {}],
    ['POST', channelsPath, { type: 'TEXT' }],
    ['PATCH', `${channelsPath}/${channelId}`, { topic: 'valid topic' }],
  ] as const) {
    await t.test(`${method} ${path}: rejects invalid names`, async () => {
      for (const { value } of invalidNames) {
        await rejects(
          method,
          path,
          { ...validFields, name: value },
          'name must contain between 1 and 100 characters',
        );
      }
    });
  }

  const fields: Array<{ field: string; values: InvalidInput[]; detail: string }> = [
    {
      field: 'type',
      values: [null, '', 'text', 'VOICE ', 'TEXT\u0000', 1, true, [], {}].map((value) => ({
        label: JSON.stringify(value),
        value,
      })),
      detail: 'type must be TEXT or VOICE',
    },
    {
      field: 'position',
      values: [null, '', '0', false, [], {}, -1, 0.1, 2147483648].map((value) => ({
        label: JSON.stringify(value),
        value,
      })),
      detail: 'position must be an integer between 0 and 2147483647',
    },
    {
      field: 'categoryId',
      values: [
        '',
        ' ',
        123,
        false,
        [],
        {},
        '33333333333343338333333333333333',
        'g3333333-3333-4333-8333-333333333333',
        `${channelId}x`,
      ].map((value) => ({ label: JSON.stringify(value), value })),
      detail: 'categoryId must be a UUID or null',
    },
  ];
  for (const { field, values, detail } of fields) {
    await t.test(`POST channels rejects invalid ${field}`, async () => {
      for (const { value } of values) {
        await rejects(
          'POST',
          channelsPath,
          { name: 'valid', type: 'TEXT', [field]: value },
          detail,
        );
      }
    });
  }

  await t.test('PATCH channels rejects invalid topics', async () => {
    for (const value of [false, 0, [], {}, 'x'.repeat(1025)]) {
      await rejects(
        'PATCH',
        `${channelsPath}/${channelId}`,
        { name: 'valid', topic: value },
        'topic must be a string of at most 1024 characters or null',
      );
    }
  });
  await t.test('POST channels rejects missing required fields', async () => {
    for (const body of [{ type: 'TEXT' }, { name: 'valid' }, {}]) {
      await rejects(
        'POST',
        channelsPath,
        body,
        'name' in body
          ? 'type must be TEXT or VOICE'
          : 'name must contain between 1 and 100 characters',
      );
    }
  });
  await t.test('POST channels rejects injected fields', async () => {
    for (const field of ['ownerId', 'serverId', 'permissions', 'id']) {
      await rejects(
        'POST',
        channelsPath,
        { name: 'valid', type: 'TEXT', [field]: userId },
        'body contains unknown fields',
      );
    }
  });
  assert.equal(databaseCalls, 0);
});
