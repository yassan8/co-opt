import test from 'node:test';
import assert from 'node:assert/strict';
import { compare } from './typecheck.mjs';

test('new error fails even when another error was fixed', () => {
  const replacement = {key:'a.ts TS1 New',line:1};
  assert.deepEqual(compare(['a.ts TS1 Old'], [replacement]), {added:[replacement],fixed:1});
});
test('moving lines is harmless but a duplicate is a new error', () => {
  const item = {key:'a.ts TS1 Old',line:99};
  assert.deepEqual(compare([item.key], [item]), {added:[],fixed:0});
  assert.deepEqual(compare([item.key], [item,item]), {added:[item],fixed:0});
});
