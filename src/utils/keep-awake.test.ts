import assert from 'node:assert/strict';
import { test } from 'node:test';

import { keepAwake } from './keep-awake.ts';

function fakeLaunch(calls: string[][]) {
  return (command: string, args: string[]) => {
    calls.push([command, ...args]);
    return { on: () => undefined, unref: () => undefined };
  };
}

test('on macOS a run holds off idle sleep until its process ends', () => {
  const calls: string[][] = [];

  assert.equal(keepAwake('darwin', 4321, fakeLaunch(calls)), true);
  assert.deepEqual(calls, [['caffeinate', '-i', '-w', '4321']]);
});

test('outside macOS nothing is started', () => {
  const calls: string[][] = [];

  assert.equal(keepAwake('win32', 4321, fakeLaunch(calls)), false);
  assert.equal(keepAwake('linux', 4321, fakeLaunch(calls)), false);
  assert.deepEqual(calls, []);
});

test('a caffeinate that cannot start does not stop the run', () => {
  assert.equal(
    keepAwake('darwin', 4321, () => {
      throw new Error('ENOENT');
    }),
    false,
  );
});
