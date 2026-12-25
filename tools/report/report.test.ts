import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { cleanReports, listReports } from './clean.ts';
import { syntheticRun } from './fixture.ts';
import { chooseReportDir, featureFolders, reportName } from './folder.ts';
import { API_CALL_MEDIA_TYPE, buildPayload, summarize } from './payload.ts';
import { latestReport, runnerTokens, writeReport } from './writer.ts';

test('report folder name: one feature, several joined with +, and all-features', () => {
  const available = ['droppable', 'practice-form', 'web-tables'];
  assert.equal(
    reportName(['features/droppable/a.feature:3'], available),
    'test-report-droppable',
  );
  assert.equal(
    reportName(
      ['features/web-tables/w.feature:1', 'features/droppable/a.feature:3'],
      available,
    ),
    'test-report-droppable+web-tables',
  );
  assert.equal(
    reportName(
      available.map((name) => `features/${name}/x.feature:1`),
      available,
    ),
    'test-report-all-features',
  );
});

test('one report folder per start date, -2 for another run, reused for the same run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-report-'));
  const cwd = process.cwd();
  try {
    process.chdir(root);
    const start = new Date(2026, 10, 9, 8, 30).getTime();
    const envelopes = syntheticRun(root, { total: 60, start });
    const payload = buildPayload(envelopes, { tags: '' }, '1.65.0', []);
    assert.deepEqual(featureFolders(root), [
      'droppable',
      'practice-form',
      'resizable',
      'web-tables',
    ]);
    const first = await writeReport(payload, { prerender: false });
    assert.equal(first.base, 'test-report-all-features');
    assert.match(first.dir, /reports\/2026-11-09\/test-report-all-features$/);
    assert.ok(existsSync(join(first.dir, 'test-report-all-features.html')));
    assert.equal(first.missing, 0);
    const data = readFileSync(join(first.dir, 'data.js'), 'utf8');
    assert.match(data, /^window\.RUN_REPORT = /);
    assert.doesNotMatch(data, /base64|"sources"/);
    const shots = readdirSync(join(first.dir, 'shots'));
    assert.equal(
      shots.length,
      payload.testCases.filter((item) => item.shot).length,
    );
    assert.ok(
      payload.testCases.every(
        (item) => !item.shot || shots.includes(item.shot.slice(6)),
      ),
    );

    const again = await writeReport(payload, { prerender: false });
    assert.equal(again.dir, first.dir);
    const other = await writeReport(
      { ...payload, run: { ...payload.run, startTime: start + 60000 } },
      { prerender: false },
    );
    assert.equal(other.base, 'test-report-all-features-2');
    assert.ok(existsSync(join(other.dir, 'test-report-all-features-2.html')));
    assert.equal(latestReport('reports')?.html, other.html);
    assert.equal(
      chooseReportDir('reports', start, 'test-report-all-features').base,
      'test-report-all-features',
    );

    assert.deepEqual(
      listReports('reports')
        .map((entry) => entry.name)
        .filter((name) => name.startsWith('2026-'))
        .sort(),
      [
        '2026-11-09/test-report-all-features',
        '2026-11-09/test-report-all-features-2',
      ],
    );
    assert.deepEqual(cleanReports('reports', false), []);
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a 3000-test payload is grouped into few causes and carries no images', () => {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-report-'));
  const cwd = process.cwd();
  try {
    process.chdir(root);
    const payload = buildPayload(
      syntheticRun(root, { total: 3000 }),
      {},
      '',
      [],
    );
    const failed = payload.summary.failedTestCases;
    assert.equal(payload.testCases.length, 3000);
    assert.ok(failed > 300, `failed ${failed}`);
    assert.ok(
      payload.triage.causes.length <= 30,
      `causes ${payload.triage.causes.length}`,
    );
    for (const group of ['defect', 'environment', 'check'] as const)
      assert.ok(payload.triage.counts[group].causes > 0, group);
    const { sources: _sources, ...data } = payload;
    assert.ok(JSON.stringify(data).length < 40 * 1024 * 1024);
    assert.equal(payload.summary.totalSteps, undefined);
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('an API call is listed under the step that sent it, not in the log', () => {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-report-'));
  const cwd = process.cwd();
  const call = {
    endpoint: 'GET /BookStore/v1/Books',
    withToken: false,
    status: 200,
    response: '{}',
    durationMs: 12,
  };
  try {
    process.chdir(root);
    const envelopes = syntheticRun(root, { total: 1, failRate: 0 });
    const end = envelopes.findIndex((item) => item.testStepFinished);
    const { testCaseStartedId, testStepId } = envelopes[end].testStepFinished!;
    envelopes.splice(end, 0, {
      attachment: {
        testCaseStartedId,
        testStepId,
        mediaType: API_CALL_MEDIA_TYPE,
        contentEncoding: 'IDENTITY',
        body: JSON.stringify(call),
      },
    });
    const { steps } = buildPayload(envelopes, {}, '', []).testCases[0];
    assert.deepEqual(steps[0].apiCalls, [call]);
    assert.deepEqual(steps[0].logs, []);
    assert.equal(steps[1].apiCalls, undefined);
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('the report uses the runner color tokens, light and dark', () => {
  const tokens = runnerTokens();
  assert.match(tokens, /--accent: #4338ca/);
  assert.match(tokens, /:root\[data-theme='dark'\]/);
});

test('the summary counts by test code: worst status per code, scenarios without a code left out', () => {
  const scenario = (status: string, tags: string[]) =>
    ({ status, tags }) as Parameters<typeof summarize>[0][number];
  const summary = summarize(
    [
      scenario('PASSED', ['@WEBTABLES-01']),
      scenario('FAILED', ['@WEBTABLES-01']),
      scenario('PASSED', ['@WEBTABLES-02']),
      scenario('SKIPPED', ['@WEBTABLES-03']),
      scenario('PASSED', ['@smoke']),
    ],
    1000,
  );
  assert.equal(summary.totalTestCases, 3);
  assert.equal(summary.failedTestCases, 1);
  assert.equal(summary.passedTestCases, 1);
  assert.equal(summary.skippedTestCases, 1);
  assert.equal(summary.executedTestCases, 2);
  assert.equal(summary.passRate, 50);
  assert.equal(summary.totalScenarios, 5);
  assert.equal(summary.passedScenarios, 3);
  assert.equal(summary.failedScenarios, 1);
  assert.equal(summary.skippedScenarios, 1);
});

test('without test codes the summary counts scenarios', () => {
  const summary = summarize(
    [
      { status: 'PASSED', tags: [] },
      { status: 'FAILED', tags: ['@smoke'] },
    ] as unknown as Parameters<typeof summarize>[0],
    0,
  );
  assert.equal(summary.totalTestCases, 2);
  assert.equal(summary.totalScenarios, 2);
});

test('the summary counts passed tests with a text warning', () => {
  const warning = {
    element: 'Title',
    expected: 'Saved',
    actual: 'saved.',
  };
  const scenario = (status: string, tags: string[], warned: boolean) =>
    ({
      status,
      tags,
      warnings: warned ? [warning] : undefined,
    }) as unknown as Parameters<typeof summarize>[0][number];
  const summary = summarize(
    [
      scenario('PASSED', ['@DROPPABLE-1'], true),
      scenario('PASSED', ['@DROPPABLE-2'], false),
      scenario('FAILED', ['@DROPPABLE-3'], true),
      scenario('PASSED', ['@DROPPABLE-4'], true),
      scenario('FAILED', ['@DROPPABLE-4'], false),
    ],
    0,
  );
  assert.equal(summary.warningTestCases, 1);
  assert.equal(summary.passedTestCases, 2);
  assert.equal(summary.failedTestCases, 2);
});
