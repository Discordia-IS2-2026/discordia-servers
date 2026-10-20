import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import { parseCreateRole } from '../../src/modules/roles/dtos/create-role.dto.js';

test('role parser trims before applying the Categories name limits', () => {
  assert.deepEqual(parseCreateRole({ name: ' Moderadores ' }), { name: 'Moderadores' });
  assert.equal(parseCreateRole({ name: ` ${'x'.repeat(100)} ` }).name.length, 100);
  for (const body of [
    null,
    [],
    {},
    { name: ' \t\u00a0' },
    { name: 12 },
    { name: 'x'.repeat(101) },
    { name: 'valid', serverId: 'other' },
  ]) {
    assert.throws(() => parseCreateRole(body), BadRequestError);
  }
});
