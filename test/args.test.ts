import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ArgSchema, checkArgs } from '../src/args.js';

const schema: ArgSchema = {
  properties: {
    id: { type: 'string' },
    flag: { type: 'boolean' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    from: { type: 'integer', minimum: 0 },
    kind: { type: 'string', enum: ['a', 'b'] },
    list: { type: 'array', items: { type: 'string', enum: ['x', 'y'] } },
    names: { type: 'array', items: { type: 'string' } },
  },
  required: ['id'],
};

test('checkArgs accepts good arguments and ignores optional ones that are absent', () => {
  assert.equal(checkArgs(schema, { id: 'abc' }), null);
  assert.equal(
    checkArgs(schema, { id: 'abc', flag: true, limit: 50, from: 0, kind: 'b', list: ['x', 'y'], names: [] }),
    null,
  );
});

test('checkArgs: a missing required argument is named', () => {
  assert.equal(checkArgs(schema, {}), 'Missing required argument "id".');
  assert.equal(checkArgs({ properties: {} }, {}), null);
});

test('checkArgs: unknown arguments are refused, including names every object has', () => {
  assert.match(checkArgs(schema, { id: 'a', nope: 1 })!, /^Unknown argument "nope"\. Allowed: id, flag, limit/);
  for (const key of ['constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.match(checkArgs(schema, { id: 'a', [key]: 1 })!, /^Unknown argument/, key);
  }
  // JSON.parse makes "__proto__" an ordinary own key.
  assert.match(checkArgs(schema, JSON.parse('{"id":"a","__proto__":1}'))!, /^Unknown argument "__proto__"/);
  assert.match(checkArgs({ properties: {} }, { x: 1 })!, /This tool takes no arguments\./);
});

test('checkArgs: wrong types get a plain message with the argument name', () => {
  assert.equal(checkArgs(schema, { id: 5 }), '"id" must be a string.');
  assert.equal(checkArgs(schema, { id: null }), '"id" must be a string.');
  assert.equal(checkArgs(schema, { id: 'a', flag: 'yes' }), '"flag" must be a boolean.');
  assert.equal(checkArgs(schema, { id: 'a', names: 'x' }), '"names" must be a list of strings.');
  assert.equal(checkArgs(schema, { id: 'a', names: ['a', 2] }), '"names" must be a list of strings.');
});

test('checkArgs: integers must be whole and in range', () => {
  for (const bad of [0, 51, 1.5, '3', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      checkArgs(schema, { id: 'a', limit: bad }),
      '"limit" must be a whole number from 1 to 50.',
      String(bad),
    );
  }
  assert.equal(checkArgs(schema, { id: 'a', from: -1 }), '"from" must be a whole number of at least 0.');
});

test('checkArgs: enums, and the size limits that hold whatever the schema says', () => {
  assert.equal(checkArgs(schema, { id: 'a', kind: 'c' }), '"kind" must be one of: a, b.');
  assert.match(checkArgs(schema, { id: 'a', list: ['x', 'z'] })!, /^Unknown value "z" in "list"\. Use one of: x, y\./);
  assert.match(checkArgs(schema, { id: 'x'.repeat(4097) })!, /^"id" is too long \(at most 4096 characters\)\./);
  assert.match(checkArgs(schema, { id: 'a', names: Array(201).fill('a') })!, /too many items \(at most 200\)/);
  assert.match(checkArgs(schema, { id: 'a', names: ['x'.repeat(4097)] })!, /has an item that is too long/);
  assert.match(checkArgs(schema, { id: 'a', list: ['x'.repeat(5000)] })!, /has an item that is too long/);
});

test('checkArgs cuts the name of an unknown argument, so a huge key does not fill the message', () => {
  const message = checkArgs(schema, { id: 'a', ['k'.repeat(10_000)]: 1 })!;
  assert.ok(message.length < 300);
});
