import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Logger } from 'pino';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { sendJson } from '../src/http/json.js';
import { withHttpHandling } from '../src/http/request-handler.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('global HTTP handling and health endpoints', async (t) => {
  let databaseReady = true;
  const db = {
    server: {
      findFirst: async () => {
        if (!databaseReady) throw new Error('private database connection details');
        return null;
      },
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
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  await t.test(
    'returns Problem Details for an unknown route without reflecting its query',
    async () => {
      await assertProblemDetails(await fetch(`${baseUrl}/missing?token=secret`), {
        status: 404,
        detail: 'route not found',
        instance: '/missing',
      });
    },
  );

  await t.test('returns Problem Details and Allow for a wrong health method', async () => {
    const response = await fetch(`${baseUrl}/livez`, { method: 'POST' });
    await assertProblemDetails(response, {
      status: 405,
      detail: 'method not allowed',
      instance: '/livez',
    });
    assert.equal(response.headers.get('allow'), 'GET');
  });

  await t.test('keeps liveness and readiness success contracts', async () => {
    const live = await fetch(`${baseUrl}/livez`);
    assert.equal(live.status, 200);
    assert.match(live.headers.get('content-type') ?? '', /^application\/json/);
    assert.deepEqual(await live.json(), { status: 'ok' });

    const ready = await fetch(`${baseUrl}/readyz`);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: 'ready' });
  });

  await t.test('keeps the special not-ready probe contract', async () => {
    databaseReady = false;
    const response = await fetch(`${baseUrl}/readyz`);
    assert.equal(response.status, 503);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
    assert.deepEqual(await response.json(), { status: 'not ready' });
  });
});

test('HTTP request logging uses safe transversal fields', async (t) => {
  const logs: Array<Record<string, unknown>> = [];
  const logger = {
    info: (context: Record<string, unknown>) => logs.push(context),
    debug: (context: Record<string, unknown>) => logs.push(context),
    error: (context: Record<string, unknown>) => logs.push(context),
  } as unknown as Logger;
  const app = http.createServer(
    withHttpHandling(async (_req, res) => {
      sendJson(res, 200, { ok: true });
    }, logger),
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );

  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const response = await fetch(`${baseUrl}/invites/bearer-secret/join?token=query-secret`, {
    method: 'POST',
  });
  assert.equal(response.status, 200);
  const previewResponse = await fetch(`${baseUrl}/invites/preview-secret?token=query-secret`);
  assert.equal(previewResponse.status, 200);
  assert.equal(logs.length, 2);
  assert.equal(logs[0]?.method, 'POST');
  assert.equal(logs[0]?.path, '/invites/[REDACTED]/join');
  assert.equal(logs[0]?.statusCode, 200);
  assert.equal(typeof logs[0]?.durationMs, 'number');
  assert.equal(logs[1]?.method, 'GET');
  assert.equal(logs[1]?.path, '/invites/[REDACTED]');
  assert.equal(logs[1]?.statusCode, 200);
  assert.equal(JSON.stringify(logs).includes('bearer-secret'), false);
  assert.equal(JSON.stringify(logs).includes('preview-secret'), false);
  assert.equal(JSON.stringify(logs).includes('query-secret'), false);
});
