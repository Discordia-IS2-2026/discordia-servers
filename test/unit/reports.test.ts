import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BadRequestError, HttpError } from '../../src/http/errors.js';
import {
  MAX_REPORT_REASON_LENGTH,
  parseCreateReport,
} from '../../src/modules/reports/dtos/create-report.dto.js';
import { parseListReports } from '../../src/modules/reports/dtos/list-reports.dto.js';
import { parseResolveReport } from '../../src/modules/reports/dtos/resolve-report.dto.js';
import { HttpMessageLookup } from '../../src/modules/reports/message-lookup.js';
import type { ReportReviewerReader } from '../../src/modules/reports/report-permission-checker.js';
import { RoleReportPermissionChecker } from '../../src/modules/reports/role-report-permission-checker.js';

test('parseCreateReport accepts message and user targets', () => {
  const messageId = randomUUID();
  const userId = randomUUID();
  assert.deepEqual(parseCreateReport({ targetType: 'MESSAGE', messageId, reason: ' spam ' }), {
    targetType: 'MESSAGE',
    messageId,
    reason: 'spam',
  });
  assert.deepEqual(parseCreateReport({ targetType: 'USER', userId, reason: 'acoso' }), {
    targetType: 'USER',
    userId,
    reason: 'acoso',
  });
});

test('parseCreateReport rejects malformed bodies', () => {
  const userId = randomUUID();
  for (const body of [
    null,
    [],
    'texto',
    { userId, reason: 'x' },
    { targetType: 'CHANNEL', userId, reason: 'x' },
    { targetType: 'USER', reason: 'x' },
    { targetType: 'USER', userId: 'not-a-uuid', reason: 'x' },
    // Un reporte de usuario no lleva messageId (ni al revés).
    { targetType: 'USER', userId, messageId: randomUUID(), reason: 'x' },
    { targetType: 'MESSAGE', userId, reason: 'x' },
    { targetType: 'USER', userId },
    { targetType: 'USER', userId, reason: '   ' },
    { targetType: 'USER', userId, reason: 3 },
    { targetType: 'USER', userId, reason: 'x'.repeat(MAX_REPORT_REASON_LENGTH + 1) },
  ]) {
    assert.throws(() => parseCreateReport(body), BadRequestError, JSON.stringify(body));
  }
  assert.equal(
    parseCreateReport({ targetType: 'USER', userId, reason: 'x'.repeat(MAX_REPORT_REASON_LENGTH) })
      .reason.length,
    MAX_REPORT_REASON_LENGTH,
  );
});

test('parseResolveReport only accepts a closing status', () => {
  assert.deepEqual(parseResolveReport({ status: 'RESOLVED' }), { status: 'RESOLVED' });
  assert.deepEqual(parseResolveReport({ status: 'DISMISSED' }), { status: 'DISMISSED' });
  for (const body of [{}, { status: 'PENDING' }, { status: 'RESOLVED', note: 'x' }, null]) {
    assert.throws(() => parseResolveReport(body), BadRequestError);
  }
});

test('parseListReports defaults to pending reports and validates the query', () => {
  const serverId = randomUUID();
  assert.deepEqual(parseListReports(serverId, new URLSearchParams()), {
    serverId,
    input: { status: 'PENDING', limit: 50, cursor: null },
  });
  assert.equal(
    parseListReports(serverId, new URLSearchParams('status=RESOLVED&limit=5')).input.status,
    'RESOLVED',
  );
  for (const query of ['status=OPEN', 'status=PENDING&status=RESOLVED', 'limit=0', 'other=1']) {
    assert.throws(() => parseListReports(serverId, new URLSearchParams(query)), BadRequestError);
  }
  assert.throws(() => parseListReports('nope', new URLSearchParams()), BadRequestError);
});

const reader = (
  roles: Record<string, { permissions: string[] }[]>,
  queried: (readonly string[])[] = [],
): ReportReviewerReader => ({
  findMemberRoles: async (_serverId, userId) => roles[userId] ?? null,
  findMemberIdsWithAnyPermission: async (_serverId, permissions) => {
    queried.push(permissions);
    return Object.entries(roles)
      .filter(([, memberRoles]) =>
        memberRoles.some((role) => role.permissions.some((p) => permissions.includes(p))),
      )
      .map(([userId]) => userId);
  },
});

test('RoleReportPermissionChecker lets the owner and administrators review', async () => {
  const server = { id: randomUUID(), ownerId: randomUUID() };
  const adminId = randomUUID();
  const memberId = randomUUID();
  const managerId = randomUUID();
  const roles = {
    [server.ownerId]: [],
    [adminId]: [{ permissions: ['ADMINISTRATOR'] }],
    [memberId]: [{ permissions: ['SEND_MESSAGES'] }],
    [managerId]: [{ permissions: ['MANAGE_ROLES'] }],
  };
  const checker = new RoleReportPermissionChecker();

  assert.equal(await checker.canReview(server.ownerId, server, reader(roles)), true);
  assert.equal(await checker.canReview(adminId, server, reader(roles)), true);
  assert.equal(await checker.canReview(memberId, server, reader(roles)), false);
  assert.equal(await checker.canReview(managerId, server, reader(roles)), false);
  assert.equal(await checker.canReview(randomUUID(), server, reader(roles)), false);

  const queried: (readonly string[])[] = [];
  assert.deepEqual(
    (await checker.reviewerIds(server, reader(roles, queried))).sort(),
    [server.ownerId, adminId].sort(),
  );
  assert.deepEqual(queried, [['ADMINISTRATOR']]);
});

test('RoleReportPermissionChecker can grow to another moderation permission', async () => {
  const server = { id: randomUUID(), ownerId: randomUUID() };
  const moderatorId = randomUUID();
  const roles = { [moderatorId]: [{ permissions: ['MODERATE_MEMBERS'] }] };
  const checker = new RoleReportPermissionChecker(['ADMINISTRATOR', 'MODERATE_MEMBERS']);

  assert.equal(await checker.canReview(moderatorId, server, reader(roles)), true);
  assert.deepEqual(await checker.reviewerIds(server, reader(roles)), [server.ownerId, moderatorId]);
});

test('HttpMessageLookup reads the message from messaging', async () => {
  const messageId = randomUUID();
  const message = {
    messageId,
    channelId: randomUUID(),
    authorId: randomUUID(),
    content: 'hola',
    attachments: [],
  };
  const calls: { url: string; init?: RequestInit }[] = [];
  const lookup = new HttpMessageLookup('http://messaging:4030', 'secret', async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ ...message, createdAt: new Date().toISOString() });
  });

  assert.deepEqual(await lookup.find(messageId), message);
  assert.equal(calls[0]?.url, `http://messaging:4030/internal/messages/${messageId}`);
  assert.deepEqual(calls[0]?.init?.headers, { 'x-internal-token': 'secret' });
});

test('HttpMessageLookup keeps valid attachments and drops malformed ones', async () => {
  const messageId = randomUUID();
  const image = {
    url: 'https://media.test/attachment/a.png',
    name: 'a.png',
    contentType: 'image/png',
    sizeBytes: 10,
  };
  const gif = {
    url: 'https://media.giphy.com/x.mp4',
    name: 'gif.mp4',
    contentType: 'video/mp4',
    sizeBytes: 0,
    kind: 'gif',
    provider: 'giphy',
    stillUrl: 'https://media.giphy.com/x.jpg',
    gifUrl: 'https://media.giphy.com/x.gif',
    width: 200,
    height: 150,
  };
  const lookup = new HttpMessageLookup('http://messaging:4030', undefined, async () =>
    Response.json({
      messageId,
      channelId: randomUUID(),
      authorId: randomUUID(),
      content: '',
      attachments: [image, gif, { url: 'javascript:alert(1)', name: 'x' }, null],
    }),
  );

  const found = await lookup.find(messageId);
  assert.deepEqual(found?.attachments, [
    image,
    {
      url: gif.url,
      name: gif.name,
      contentType: gif.contentType,
      sizeBytes: 0,
      kind: 'gif',
      stillUrl: gif.stillUrl,
      gifUrl: gif.gifUrl,
      width: 200,
      height: 150,
    },
  ]);
});

test('HttpMessageLookup maps 404 to null and anything else to 503', async () => {
  const messageId = randomUUID();
  const lookupWith = (respond: () => Promise<Response>) =>
    new HttpMessageLookup('http://messaging:4030', undefined, respond);

  assert.equal(
    await lookupWith(async () => new Response(null, { status: 404 })).find(messageId),
    null,
  );
  for (const respond of [
    async () => new Response(null, { status: 500 }),
    async () => new Response('not json', { status: 200 }),
    async () => Response.json({ messageId: randomUUID(), channelId: randomUUID() }),
    async (): Promise<Response> => {
      throw new TypeError('fetch failed');
    },
  ]) {
    await assert.rejects(
      lookupWith(respond).find(messageId),
      (error: unknown) => error instanceof HttpError && error.status === 503,
    );
  }
});
