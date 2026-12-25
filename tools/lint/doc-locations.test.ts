import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { staleLines, syncDoc } from './doc-locations.ts';

const OVERVIEW = 'docs/index.html';
const HOOKS = 'support/hooks.ts';
const PAGE = 'features/practice-form/practice-form.page.ts';

const read = (file: string): string =>
  readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

const overview = syncDoc(OVERVIEW, read(OVERVIEW), read);

const changed =
  (target: string, edit: (source: string) => string) =>
  (file: string): string =>
    file === target ? edit(read(file)) : read(file);

test('lines added to a source file move every location that points below them', () => {
  const moved = syncDoc(
    OVERVIEW,
    overview,
    changed(PAGE, (source) => `\n\n${source}`),
  );
  const line = Number(/page\.ts:(\d+):7/.exec(overview)?.[1]) + 2;

  assert.match(moved, new RegExp(`practice-form\\.page\\.ts:${line}:7`));
  assert.match(moved, new RegExp(`Code: .*practice-form\\.page\\.ts:${line}<`));
  assert.match(moved, new RegExp(`Code<small>\\.page\\.ts:${line}<`));
  assert.match(moved, new RegExp(`page\\.ts', hit: ${line}, `));
  assert.equal(staleLines(overview, moved).length, 4);
});

test('a snippet follows the code, and the data snippet keeps the demo edit', () => {
  const moved = syncDoc(
    OVERVIEW,
    overview,
    changed(PAGE, (source) =>
      source.replace("'Confirmation popup title'", "'Popup title'"),
    ),
  );

  assert.match(moved, /"\s+'Popup title',"/);
  assert.match(moved, /\\"Gender\\": \\"Female\\"/);
});

test('a missing anchor or an unknown location stops the check', () => {
  assert.throws(
    () =>
      syncDoc(
        OVERVIEW,
        overview,
        changed(HOOKS, (source) =>
          source.replace('Close browser', 'Quit browser'),
        ),
      ),
    /support\/hooks\.ts: expected exactly one match/,
  );
  assert.throws(
    () => syncDoc('README.md', 'See src/config/env.ts:5', read),
    /README\.md:1 shows a location in src\/config\/env\.ts/,
  );
});
