import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestError } from '../../src/http/errors.js';
import {
  parseServerActivityPeriod,
  serverActivityWindow,
} from '../../src/modules/metrics/period.js';

test('server activity accepts only supported periods', () => {
  for (const period of ['7d', '30d', '90d']) {
    assert.equal(parseServerActivityPeriod(period), period);
  }
  for (const period of [null, '', '1d', '30D', 'all']) {
    assert.throws(() => parseServerActivityPeriod(period), BadRequestError);
  }
});

test('server activity windows are rolling half-open UTC intervals', () => {
  const to = new Date('2026-10-30T12:34:56.000Z');
  assert.deepEqual(serverActivityWindow('7d', to), {
    from: new Date('2026-10-23T12:34:56.000Z'),
    to,
  });
  assert.deepEqual(serverActivityWindow('30d', to), {
    from: new Date('2026-09-30T12:34:56.000Z'),
    to,
  });
  assert.deepEqual(serverActivityWindow('90d', to), {
    from: new Date('2026-08-01T12:34:56.000Z'),
    to,
  });
});
