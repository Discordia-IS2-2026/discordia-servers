import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError, NotFoundError } from '../../src/http/errors.js';
import { parseCreateChannel } from '../../src/modules/channels/dtos/create-channel.dto.js';
import { parseUpdateChannel } from '../../src/modules/channels/dtos/update-channel.dto.js';
import { parseUpdateThread } from '../../src/modules/channels/dtos/update-thread.dto.js';
import { parseCreateInvitation } from '../../src/modules/invitations/dtos/create-invitation.dto.js';
import { parseInvitationCode } from '../../src/modules/invitations/dtos/invitation-code.dto.js';
import { parseCreateServer as parseCreate } from '../../src/modules/servers/dtos/create-server.dto.js';
import { SERVER_NAME_MAX_LENGTH } from '../../src/modules/servers/servers.constants.js';

const rejects = (parser: (body: unknown) => unknown, values: readonly unknown[]) => {
  for (const value of values) assert.throws(() => parser(value), BadRequestError);
};

test('channel numeric positions reject non-finite values before JSON serialization', () => {
  for (const position of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(
      () => parseCreateChannel({ name: 'valid', type: 'TEXT', position }),
      BadRequestError,
    );
  }
});

test('channel names preserve supported Unicode and nullable fields retain their meaning', () => {
  for (const name of ['reunión', '日本語', '🎮 juegos', 'preguntas-y-respuestas', 'tema #1']) {
    assert.equal(
      parseCreateChannel({ name, type: 'TEXT', categoryId: null, position: 0 }).name,
      name,
    );
    assert.deepEqual(parseUpdateChannel({ name, topic: null }), { name, topic: null });
  }
  assert.equal(
    parseCreateChannel({ name: 'valid', type: 'TEXT', categoryId: null }).categoryId,
    null,
  );
  assert.deepEqual(parseUpdateChannel({ topic: '' }), { topic: '' });
});

test('parseCreateServer trims valid fields and enforces exact boundaries', () => {
  const media = 'http://localhost:9000/discordia-media';
  const parseCreateServer = (body: unknown) => parseCreate(body, media);
  const maximum = 's'.repeat(SERVER_NAME_MAX_LENGTH);
  assert.deepEqual(parseCreateServer({ name: ` ${maximum} ` }), {
    name: maximum,
    iconUrl: null,
    template: 'custom',
  });
  assert.deepEqual(
    parseCreateServer({
      name: ' Server ',
      iconUrl: ` ${media}/server_icon/87ccc7a1-eba2-4ec9-abb2-74881bec06c7.png `,
    }),
    {
      name: 'Server',
      iconUrl: `${media}/server_icon/87ccc7a1-eba2-4ec9-abb2-74881bec06c7.png`,
      template: 'custom',
    },
  );
  assert.deepEqual(parseCreateServer({ name: 'Server', iconUrl: null }), {
    name: 'Server',
    iconUrl: null,
    template: 'custom',
  });
  for (const template of ['custom', 'gaming', 'friends', 'study', 'school']) {
    assert.equal(parseCreateServer({ name: 'Server', template }).template, template);
  }
  rejects(parseCreateServer, [
    null,
    [],
    'server',
    {},
    { name: '' },
    { name: '   ' },
    { name: 3 },
    { name: `${maximum}x` },
    { name: 'Server', iconUrl: '' },
    { name: 'Server', iconUrl: '   ' },
    { name: 'Server', iconUrl: 3 },
    { name: 'Server', iconUrl: 'https://evil.example/icon.png' },
    // Crear también exige el purpose del ícono (CA3).
    { name: 'Server', iconUrl: `${media}/attachment/87ccc7a1-eba2-4ec9-abb2-74881bec06c7.pdf` },
    { name: 'Server', iconUrl: `${media}/server_banner/87ccc7a1-eba2-4ec9-abb2-74881bec06c7.png` },
    { name: 'Server', unknown: true },
    { name: 'Server', template: 'unknown' },
    { name: 'Server', template: 'GAMING' },
    { name: 'Server', template: null },
    { name: 'Server', template: 1 },
  ]);
});

test('parseCreateInvitation accepts nullable limits and rejects invalid types and boundaries', () => {
  const timestamp = '2026-09-18T12:30:45.123Z';
  assert.deepEqual(parseCreateInvitation({}), { expiresAt: null, maxUses: null });
  assert.deepEqual(parseCreateInvitation({ expiresAt: null, maxUses: null }), {
    expiresAt: null,
    maxUses: null,
  });
  assert.deepEqual(parseCreateInvitation({ expiresAt: timestamp, maxUses: 1 }), {
    expiresAt: new Date(timestamp),
    maxUses: 1,
  });
  assert.equal(parseCreateInvitation({ maxUses: 2_147_483_647 }).maxUses, 2_147_483_647);
  rejects(parseCreateInvitation, [
    null,
    [],
    { unknown: true },
    { expiresAt: '2026-09-18' },
    { expiresAt: 'invalid' },
    { expiresAt: 123 },
    { maxUses: 0 },
    { maxUses: -1 },
    { maxUses: 1.5 },
    { maxUses: 2_147_483_648 },
    { maxUses: '1' },
    { maxUses: Number.NaN },
    { maxUses: Number.POSITIVE_INFINITY },
  ]);
});

test('parseCreateChannel enforces names, channel types, positions and category IDs', () => {
  const categoryId = '33333333-3333-4333-8333-333333333333';
  assert.deepEqual(parseCreateChannel({ name: ` ${'c'.repeat(100)} `, type: 'TEXT' }), {
    name: 'c'.repeat(100),
    type: 'TEXT',
    position: undefined,
    categoryId: null,
  });
  assert.deepEqual(
    parseCreateChannel({ name: 'Voice', type: 'VOICE', position: 2_147_483_647, categoryId }),
    { name: 'Voice', type: 'VOICE', position: 2_147_483_647, categoryId },
  );
  rejects(parseCreateChannel, [
    null,
    [],
    { name: '', type: 'TEXT' },
    { name: 'c'.repeat(101), type: 'TEXT' },
    { name: 'general', type: 'VIDEO' },
    { name: 'general', type: 'TEXT', position: -1 },
    { name: 'general', type: 'TEXT', position: 1.5 },
    { name: 'general', type: 'TEXT', position: 2_147_483_648 },
    { name: 'general', type: 'TEXT', categoryId: 'invalid' },
    { name: 'general', type: 'TEXT', extra: true },
  ]);
});

test('parseUpdateChannel supports partial changes and exact topic boundaries', () => {
  const categoryId = '33333333-3333-4333-8333-333333333333';
  assert.deepEqual(parseUpdateChannel({ categoryId }), { categoryId });
  assert.deepEqual(parseUpdateChannel({ categoryId: null }), { categoryId: null });
  rejects(
    parseUpdateChannel,
    ['', ' ', false, 0, [], {}, 'invalid', undefined].map((categoryId) => ({ categoryId })),
  );
  assert.deepEqual(parseUpdateChannel({ name: ` ${'n'.repeat(100)} ` }), {
    name: 'n'.repeat(100),
  });
  assert.deepEqual(parseUpdateChannel({ topic: 't'.repeat(1024) }), { topic: 't'.repeat(1024) });
  assert.deepEqual(parseUpdateChannel({ topic: null }), { topic: null });
  assert.deepEqual(parseUpdateChannel({ topic: '' }), { topic: '' });
  rejects(parseUpdateChannel, [
    null,
    [],
    {},
    { name: '' },
    { name: 'n'.repeat(101) },
    { topic: 1 },
    { topic: 't'.repeat(1025) },
    { name: 'valid', type: 'TEXT' },
  ]);
});

test('parseInvitationCode accepts only the current URL-safe 32-character contract', () => {
  const code = 'Abcdefghijklmnopqrstuvwxyz_12345';
  assert.equal(code.length, 32);
  assert.equal(parseInvitationCode(code), code);
  for (const value of [undefined, '', 'a'.repeat(31), 'a'.repeat(33), 'invalid/code']) {
    assert.throws(() => parseInvitationCode(value), NotFoundError);
  }
});

test('parseUpdateThread accepts resolution fields and rejects contradictions', () => {
  const answer = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(parseUpdateThread({ resolved: true }), { resolved: true });
  assert.deepEqual(parseUpdateThread({ acceptedMessageId: answer }), { acceptedMessageId: answer });
  assert.deepEqual(parseUpdateThread({ acceptedMessageId: null }), { acceptedMessageId: null });
  assert.deepEqual(parseUpdateThread({ resolved: false, acceptedMessageId: null }), {
    resolved: false,
    acceptedMessageId: null,
  });
  for (const body of [
    { resolved: 'yes' },
    { acceptedMessageId: 'not-a-uuid' },
    { acceptedMessageId: 42 },
    { resolved: false, acceptedMessageId: answer },
    { solved: true },
  ]) {
    assert.throws(() => parseUpdateThread(body), BadRequestError);
  }
});
