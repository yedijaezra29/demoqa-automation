import assert from 'node:assert/strict';
import { test } from 'node:test';

import { violationsIn } from './architecture.ts';

const ids = (file: string, source: string): string[] =>
  violationsIn(file, source).map((line) => line.split('  ')[1]);

test('each layer rule reports the file and line that breaks it', () => {
  assert.deepEqual(
    violationsIn(
      'features/a/a.page.ts',
      "ok();\nthis.page.locator('#x').click();",
    ),
    [
      'features/a/a.page.ts:2  selector-only-in-locators  Selectors belong in the <name>.locators.ts file',
    ],
  );
  assert.deepEqual(
    ids(
      'features/a/a.steps.ts',
      "import { UIAction } from '../../src/core/UIAction.ts';",
    ),
    ['thin-steps'],
  );
  assert.deepEqual(ids('support/a.ts', 'await page.waitForTimeout(500);'), [
    'no-wait-for-timeout',
  ]);
  assert.deepEqual(ids('components/a.ts', 'expect(1)'), [
    'no-expect-in-ui-layer',
  ]);
  assert.deepEqual(ids('support/a.ts', 'open({ timeout: 5000 })'), [
    'no-raw-timeout',
  ]);
  assert.deepEqual(ids('features/a/a.steps.ts', '\n'.repeat(300)), [
    'steps-max-lines',
  ]);
});

test('locator files and the core layer keep what they own', () => {
  assert.deepEqual(
    ids('features/a/a.locators.ts', "this.page.locator('#x')"),
    [],
  );
  assert.deepEqual(
    ids('src/core/UIAssert.ts', 'const DEFAULT_TIMEOUT = 5000;'),
    [],
  );
});
