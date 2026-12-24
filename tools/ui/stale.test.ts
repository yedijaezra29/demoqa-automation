import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CodeFingerprint } from './stale.ts';

test('the fingerprint flags served code that changed after start, checks at most once per interval and ignores unserved files', () => {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-stale-'));
  try {
    mkdirSync(join(root, 'tools/ui/public'), { recursive: true });
    mkdirSync(join(root, 'test-data'), { recursive: true });
    const served = join(root, 'tools/ui/server.ts');
    const data = join(root, 'test-data/test-data.ts');
    writeFileSync(served, 'export const a = 1;\n');
    writeFileSync(data, 'export const b = 1;\n');
    writeFileSync(join(root, 'tools/ui/public/app.js'), 'one');
    let time = 1_000;
    const fingerprint = new CodeFingerprint(
      root,
      ['tools/ui', 'test-data', 'src/missing'],
      5_000,
      () => time,
    );
    assert.equal(fingerprint.stale(), false);

    writeFileSync(served, 'export const a = 2;\n');
    time += 4_999;
    assert.equal(fingerprint.stale(), false);
    time += 1;
    assert.equal(fingerprint.stale(), true);

    writeFileSync(served, 'export const a = 1;\n');
    time += 5_000;
    assert.equal(fingerprint.stale(), false);

    writeFileSync(join(root, 'tools/ui/public/app.js'), 'two');
    writeFileSync(join(root, 'tools/ui/server.test.ts'), 'test');
    writeFileSync(join(root, 'tools/ui/browser.check.ts'), 'check');
    writeFileSync(join(root, 'tools/ui/demo.fixture.ts'), 'fixture');
    time += 5_000;
    assert.equal(fingerprint.stale(), false);

    const later = new Date(Date.now() + 60_000);
    utimesSync(data, later, later);
    time += 5_000;
    assert.equal(fingerprint.stale(), false);

    writeFileSync(join(root, 'test-data/extra.ts'), 'export const c = 1;\n');
    time += 5_000;
    assert.equal(fingerprint.stale(), true);
    rmSync(join(root, 'test-data/extra.ts'));
    time += 5_000;
    assert.equal(fingerprint.stale(), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
