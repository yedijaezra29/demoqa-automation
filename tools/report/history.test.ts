import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  activeCycle,
  allRuns,
  attachRun,
  caseIdentity,
  closeCycle,
  cycleResults,
  openCycle,
  recordRun,
  summarizeCycle,
  type Attempt,
  type RecordedRun,
} from './history.ts';
import { knownResult, readKnownDefects } from './known-defects.ts';

const a = caseIdentity(
  'features/web-tables/web-tables.feature',
  'WEBTABLES-01',
  'Add several users at once',
);
const b = caseIdentity(
  'features/web-tables/web-tables.feature',
  'WEBTABLES-02',
  'Search for a user that was added',
);
const c = caseIdentity(
  'features/droppable/droppable.feature',
  'DROPPABLE-01',
  'Drag the Drag Me box onto the drop target',
);
const attempt = (item: typeof a, status: string, message = ''): Attempt => ({
  ...item,
  status,
  message,
  startedAt: 1,
});
const run = (id: string, startedAt: number, cases: Attempt[]): RecordedRun => ({
  id,
  startedAt,
  phase: 'finished',
  cases,
});

test('cycle keeps attempts, uses the latest result that ran, ignores later skips, and can add an earlier run', () => {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-cycles-'));
  try {
    recordRun(
      root,
      run('early', 1, [attempt(c, 'FAILED', 'Drop target should be visible')]),
    );
    const cycle = openCycle(root, 'Regression QA', [a, b, c], { now: 2 });
    assert.equal(activeCycle(root)?.id, cycle.id);
    assert.equal(
      openCycle(root, 'regression QA', [a], { reuse: true }).id,
      cycle.id,
    );
    assert.throws(
      () => openCycle(root, 'Different', [a]),
      /Close the active cycle/,
    );
    assert.throws(() => attachRun(root, 'early', 'stale'), /cycle changed/);

    recordRun(
      root,
      run('first', 3, [
        attempt(a, 'FAILED', 'Table rows'),
        attempt(b, 'PASSED'),
        attempt(c, 'PASSED'),
      ]),
      cycle,
    );
    recordRun(root, run('partial', 4, [attempt(a, 'PASSED')]), cycle);
    let results = cycleResults(
      cycle.scope,
      allRuns(root).byCycle.get(cycle.id)!,
    );
    assert.equal(results.get(a.id)?.status, 'PASSED');
    assert.equal(results.get(b.id)?.status, 'PASSED');

    recordRun(
      root,
      run('second', 5, [
        attempt(a, 'PASSED'),
        attempt(b, 'FAILED', 'Table rows'),
        attempt(c, 'SKIPPED'),
      ]),
      cycle,
    );
    recordRun(
      root,
      run('third', 6, [attempt(a, 'SKIPPED'), attempt(b, 'SKIPPED')]),
      cycle,
    );
    attachRun(root, 'early', cycle.id);
    attachRun(root, 'early', cycle.id);
    const stored = allRuns(root);
    assert.equal(stored.unassigned.length, 0);
    assert.equal(stored.runs.length, 5);
    assert.deepEqual(
      stored.runs.map(({ id }) => id),
      ['early', 'first', 'partial', 'second', 'third'],
    );
    results = cycleResults(cycle.scope, stored.byCycle.get(cycle.id)!);
    assert.equal(results.get(a.id)?.status, 'PASSED');
    assert.equal(results.get(b.id)?.status, 'FAILED');
    assert.equal(results.get(c.id)?.status, 'PASSED');
    const summary = summarizeCycle(cycle.scope, results, [], cycle.name);
    assert.equal(summary.executed, 3);
    assert.equal(summary.passed, 2);
    assert.equal(summary.features[0].feature, 'web-tables');
    closeCycle(root, cycle.id, 7);
    assert.equal(activeCycle(root), undefined);
    assert.equal(allRuns(root).runs.length, 5);
    assert.throws(
      () => openCycle(root, 'Regression QA', [c]),
      /already in use/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a cycle lock left by a crashed process is replaced after a minute, a fresh one still blocks', () => {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-history-lock-'));
  try {
    const lock = join(root, 'history/.cycles.lock');
    const scope = [caseIdentity('features/demo/demo.feature', 'DEMO-1', 'One')];
    mkdirSync(lock, { recursive: true });
    assert.throws(
      () => openCycle(root, 'Fresh lock', scope),
      /Another process is updating cycles/,
    );
    const old = new Date(Date.now() - 120000);
    utimesSync(lock, old, old);
    assert.equal(openCycle(root, 'Stale lock', scope).name, 'Stale lock');
    assert.equal(existsSync(lock), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a known defect needs its code and its evidence, and a pass asks for a retest', () => {
  assert.equal(typeof readKnownDefects(), 'object');
  const known = {
    'WEBTABLES-01': {
      defect: 'DQ-1',
      note: 'The table keeps the old row count',
      match: 'Table rows',
    },
    'DROPPABLE-01': { defect: 'DQ-2', note: 'The target keeps its text' },
  };
  const rows = 'Table rows should have 2 element(s)';
  assert.deepEqual(knownResult(attempt(a, 'FAILED', rows), known), {
    kind: 'known',
    defect: 'DQ-1',
  });
  assert.deepEqual(knownResult(attempt(a, 'FAILED', rows), known, 'check'), {
    kind: 'known',
    defect: 'DQ-1',
  });
  assert.deepEqual(
    knownResult(attempt(a, 'FAILED', 'Popup is missing'), known, 'defect'),
    { kind: 'new' },
  );
  assert.equal(
    knownResult(attempt(a, 'FAILED', rows), known, 'environment'),
    undefined,
  );
  assert.deepEqual(knownResult(attempt(a, 'PASSED'), known), {
    kind: 'retest',
    defect: 'DQ-1',
  });
  assert.equal(knownResult(attempt(a, 'SKIPPED'), known), undefined);
  assert.deepEqual(
    knownResult({ ...attempt(a, 'FAILED'), evidence: [rows] }, known),
    { kind: 'known', defect: 'DQ-1' },
  );
  const withoutMatch = attempt(c, 'FAILED', 'Any message');
  assert.equal(knownResult(withoutMatch, known, 'check'), undefined);
  assert.deepEqual(knownResult(withoutMatch, known, 'defect'), {
    kind: 'known',
    defect: 'DQ-2',
  });
});

test('run summary counts a repeated case identity once', () => {
  const rows = [
    attempt(a, 'PASSED'),
    attempt(a, 'PASSED'),
    attempt(b, 'FAILED', 'Table rows'),
  ];
  const summary = summarizeCycle(
    rows,
    new Map(rows.map((item) => [item.id, item])),
    [],
  );
  assert.deepEqual(
    [summary.planned, summary.executed, summary.passed, summary.failed],
    [2, 2, 1, 1],
  );
  assert.deepEqual(summary.features, [
    { feature: 'web-tables', planned: 2, executed: 2, failed: 1 },
  ]);
});

test('cycle summary classifies environment failures', () => {
  const result = attempt(a, 'FAILED', 'page.goto: net::ERR_CONNECTION_RESET');
  const summary = summarizeCycle([a], new Map([[a.id, result]]), []);
  assert.equal(summary.groups.environment, 1);
});

test('Cucumber coordinator persists local terminal runs, uses CYCLE, and ignores dry-run', () => {
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'demoqa-history-cucumber-'));
  try {
    mkdirSync(join(root, 'features/demo'), { recursive: true });
    writeFileSync(
      join(root, 'features/demo/demo.feature'),
      [
        'Feature: Fixture',
        ...Array.from({ length: 50 }, (_, i) => [
          `  @DEMO-${i + 1}`,
          `  Scenario: Local fixture ${i + 1}`,
          '    Given a local step',
        ]).flat(),
      ].join('\n'),
    );
    writeFileSync(
      join(root, 'steps.mjs'),
      `import { Given } from ${JSON.stringify(join(repo, 'node_modules/@cucumber/cucumber/lib/index.js'))}; Given('a local step', () => {});`,
    );
    writeFileSync(
      join(root, 'cucumber.mjs'),
      `export default { paths: ['features/**/*.feature'], import: ['steps.mjs'], format: ['summary'], plugin: [${JSON.stringify(join(repo, 'tools/report/history-plugin.ts'))}] };`,
    );
    const cli = (cycle: string, args: string[] = []) =>
      spawnSync(
        process.execPath,
        [
          '--import',
          join(repo, 'node_modules/tsx/dist/esm/index.mjs'),
          join(repo, 'node_modules/@cucumber/cucumber/bin/cucumber-js'),
          ...args,
        ],
        { cwd: root, env: { ...process.env, CYCLE: cycle }, encoding: 'utf8' },
      );
    const dry = cli('Dry', ['--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    const short = cli('Dry short', ['-d']);
    assert.equal(short.status, 0, short.stderr);
    assert.equal(existsSync(join(root, 'history')), false);
    const loose = cli('');
    assert.equal(loose.status, 0, loose.stderr);
    assert.match(loose.stderr, /No active regression cycle for these 50 tests/);
    assert.equal(allRuns(root).unassigned[0].cases.length, 50);
    const tracked = cli('Terminal', ['--tags', '@DEMO-1']);
    assert.equal(tracked.status, 0, tracked.stderr);
    const cycle = activeCycle(root)!;
    assert.equal(cycle.name, 'Terminal');
    assert.equal(cycle.scope.length, 1);
    assert.equal(
      allRuns(root).byCycle.get(cycle.id)?.[0].cases[0].status,
      'PASSED',
    );
    const outside = cli('', ['--tags', '@DEMO-2']);
    assert.equal(outside.status, 0, outside.stderr);
    assert.match(
      outside.stderr,
      /No test in this run is in the scope of cycle "Terminal"\. This run will be saved as unassigned/,
    );
    assert.equal(allRuns(root).byCycle.get(cycle.id)?.length, 1);
    assert.equal(allRuns(root).unassigned.length, 2);
    const mixed = cli('Terminal', ['--tags', '@DEMO-1 or @DEMO-6']);
    assert.equal(mixed.status, 0, mixed.stderr);
    assert.match(
      mixed.stderr,
      /1 of 2 tests in this run is outside the scope of cycle "Terminal"/,
    );
    assert.equal(allRuns(root).byCycle.get(cycle.id)?.length, 2);
    assert.equal(activeCycle(root)!.scope.length, 1);
    const other = cli('Other', ['--tags', '@DEMO-3']);
    assert.equal(other.status, 0, other.stderr);
    assert.match(other.stderr, /Close the active cycle .* saved as unassigned/);
    assert.equal(allRuns(root).unassigned.length, 3);
    mkdirSync(join(root, 'history/.cycles.lock'));
    const locked = cli('Terminal', ['--tags', '@DEMO-4']);
    assert.equal(locked.status, 0, locked.stderr);
    assert.match(locked.stderr, /Another process is updating cycles/);
    writeFileSync(join(root, 'history/cycles.json'), '{');
    const broken = cli('', ['--tags', '@DEMO-5']);
    assert.equal(broken.status, 0, broken.stderr);
    assert.match(broken.stderr, /Could not use the regression cycle/);
    assert.equal(allRuns(root, []).unassigned.length, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
