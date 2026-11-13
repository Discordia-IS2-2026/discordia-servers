import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import { isMediaStorageUrl } from '../../src/modules/servers/dtos/server-fields.js';
import { parseUpdateServer as parseUpdate } from '../../src/modules/servers/dtos/update-server.dto.js';
import { SERVER_NAME_MAX_LENGTH } from '../../src/modules/servers/servers.constants.js';

const media = 'http://localhost:9000/discordia-media';
const parseUpdateServer = (body: unknown) => parseUpdate(body, media);
const icon = `${media}/server_icon/a.png`;
const banner = `${media}/server_banner/b.webp`;

test('parseUpdateServer accepts any non-empty subset and keeps absent fields absent', () => {
  assert.deepEqual(parseUpdateServer({ name: ' Renamed ' }), { name: 'Renamed' });
  assert.deepEqual(parseUpdateServer({ iconUrl: ` ${icon} ` }), { iconUrl: icon });
  assert.deepEqual(parseUpdateServer({ bannerUrl: banner }), { bannerUrl: banner });
  assert.deepEqual(parseUpdateServer({ name: 'All', iconUrl: icon, bannerUrl: banner }), {
    name: 'All',
    iconUrl: icon,
    bannerUrl: banner,
  });
  const maximum = 's'.repeat(SERVER_NAME_MAX_LENGTH);
  assert.deepEqual(parseUpdateServer({ name: ` ${maximum} ` }), { name: maximum });
});

test('parseUpdateServer treats null images as removal', () => {
  assert.deepEqual(parseUpdateServer({ iconUrl: null, bannerUrl: null }), {
    iconUrl: null,
    bannerUrl: null,
  });
});

test('parseUpdateServer rejects invalid bodies with the create rules (CA3)', () => {
  const cases: [unknown, RegExp][] = [
    [null, /JSON object/],
    [[], /JSON object/],
    ['name', /JSON object/],
    [{}, /no unknown fields/],
    [{ name: 'ok', ownerId: 'x' }, /no unknown fields/],
    [{ defaultPermissions: [] }, /no unknown fields/],
    [{ name: '' }, /between 1 and 100/],
    [{ name: '   ' }, /between 1 and 100/],
    [{ name: null }, /between 1 and 100/],
    [{ name: 's'.repeat(SERVER_NAME_MAX_LENGTH + 1) }, /between 1 and 100/],
    [{ iconUrl: '' }, /iconUrl must be a non-empty string or null/],
    [{ iconUrl: '  ' }, /iconUrl must be a non-empty string or null/],
    [{ iconUrl: 3 }, /iconUrl must be a non-empty string or null/],
    [{ bannerUrl: '' }, /bannerUrl must be a non-empty string or null/],
    [{ bannerUrl: {} }, /bannerUrl must be a non-empty string or null/],
    [
      { iconUrl: 'https://evil.example/x.png' },
      /iconUrl must be a URL from the Discordia media service/,
    ],
    [
      { bannerUrl: 'https://evil.example/x.png' },
      /bannerUrl must be a URL from the Discordia media service/,
    ],
    // One invalid field invalidates the whole edit: nothing partial is applied.
    [{ name: 'Valid', bannerUrl: '' }, /bannerUrl/],
  ];
  for (const [body, message] of cases) {
    assert.throws(
      () => parseUpdateServer(body),
      (error: unknown) => {
        assert.ok(error instanceof BadRequestError);
        assert.match(error.message, message);
        return true;
      },
    );
  }
});

test('only object URLs under the media base are media URLs (D3)', () => {
  for (const url of [
    `${media}/server_icon/a.png`,
    `${media}/server_banner/b.webp`,
    'HTTP://LOCALHOST:9000/discordia-media/server_icon/a.png',
    'http://localhost:9000/discordia-media/a/../server_icon/a.png',
  ])
    assert.equal(isMediaStorageUrl(url, media), true, url);
  for (const url of [
    'https://evil.example/server_icon/a.png',
    'https://localhost:9000/discordia-media/server_icon/a.png',
    'http://localhost:9001/discordia-media/server_icon/a.png',
    'http://localhost:9000/discordia-media-evil/a.png',
    'http://localhost:9000/discordia-mediax.png',
    'http://localhost:9000/discordia-media',
    'http://localhost:9000/discordia-media/',
    'http://localhost:9000/discordia-media/../other-bucket/a.png',
    'http://localhost:9000/discordia-media/%2e%2e/other-bucket/a.png',
    'http://localhost:9000.evil.example/discordia-media/a.png',
    'http://localhost:9000@evil.example/discordia-media/a.png',
    'javascript:alert(1)//http://localhost:9000/discordia-media/a.png',
    'discordia-media/a.png',
  ])
    assert.equal(isMediaStorageUrl(url, media), false, url);
});

test('an external URL invalidates the whole edit (CA3)', () => {
  assert.throws(
    () =>
      parseUpdateServer({ name: 'Valid', iconUrl: icon, bannerUrl: 'https://evil.example/b.png' }),
    /bannerUrl must be a URL from the Discordia media service \(http:\/\/localhost:9000\/discordia-media\/\.\.\.\)/,
  );
});
