import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  autoGroup,
  describeCause,
  environmentCode,
  normalizeCause,
  readTriageRules,
  removeTriageRule,
  saveTriageRule,
  triage,
  type TriageItem,
} from './triage.ts';

const mismatch = (value: string) =>
  `Error: Drop target should display "${value}" | last attempt: Expected "${value}", received "Drop Here" | attempts: 1, elapsed: 0ms, timeout: 1ms`;

const missing =
  'Error: Submit button should be visible | last attempt: Timeout 15000ms exceeded | attempts: 3, elapsed: 15000ms, timeout: 15000ms';

const failed = (code: string, message: string, shot?: string): TriageItem => ({
  key: code,
  code,
  status: 'FAILED',
  message,
  shot,
});

const withRulesFile = (run: (file: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-triage-'));
  try {
    run(join(dir, 'rules.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('a cause drops long numbers, dates, emails, and file names but keeps the element name', () => {
  assert.equal(
    normalizeCause(
      'Mobile 081234567890 was rejected at 09/11/2026 14:37:35 (features/form/form.page.ts:12)',
    ),
    'Mobile … was rejected at … … (….ts)',
  );
  assert.equal(
    normalizeCause('The form stayed open for sari.w@example.com. Fields: Age'),
    'The form stayed open for …@…. Fields: Age',
  );
});

test('failures with the same cause share one card, and each lands in one group', () => {
  const result = triage([
    { key: 'D-01', code: 'D-01', status: 'PASSED' },
    failed('D-02', mismatch('Dropped!'), 'shots/a.jpeg'),
    failed('D-03', mismatch('Accepted'), 'shots/b.jpeg'),
    failed('D-04', 'page.goto: net::ERR_CONNECTION_RESET'),
    failed('D-05', missing),
    { key: 'D-06', code: 'D-06', status: 'UNDEFINED' },
  ]);
  assert.deepEqual(
    result.causes.map((cause) => [cause.group, cause.keys]),
    [
      ['defect', ['D-02', 'D-03']],
      ['check', ['D-05']],
      ['check', ['D-06']],
      ['environment', ['D-04']],
    ],
  );
  assert.equal(result.causes[0].shot, 'shots/a.jpeg');
  assert.equal(result.causes[0].element, 'Drop target');
  assert.equal(result.causes[3].code, 'CONNECTION_RESET');
  assert.deepEqual(result.categories, { triage: 4, known: 0, environment: 1 });
});

test('a rule from the rules file overrides the automatic group', () => {
  const match = 'element not found on the page · Submit button';
  withRulesFile((file) => {
    assert.throws(() => saveTriageRule({ match: 'x', group: 'known' }, file));
    saveTriageRule({ match, group: 'environment' }, file);
    saveTriageRule({ match, group: 'defect' }, file);
    assert.equal(readTriageRules(file).length, 1);
    const [cause] = triage(
      [failed('A', missing)],
      readTriageRules(file),
    ).causes;
    assert.equal(cause.autoGroup, 'check');
    assert.equal(cause.group, 'defect');
    removeTriageRule(match, file);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { rules: [] });
  });
});

test('only possible defects are rated, by the kind of check, and a rule can change it', () => {
  const items = [
    failed('A', mismatch('Dropped!')),
    failed(
      'B',
      'Error: Table rows should have 2 element(s) | last attempt: Expected 2, received 3',
    ),
    failed('C', missing),
  ];
  assert.deepEqual(
    triage(items).causes.map(({ keys, severity, priority }) => [
      keys[0],
      severity,
      priority,
    ]),
    [
      ['B', 'medium', 'P1'],
      ['A', 'low', 'P2'],
      ['C', undefined, undefined],
    ],
  );
  withRulesFile((file) => {
    saveTriageRule(
      {
        match: 'Text does not match · Drop target',
        group: 'defect',
        severity: 'critical',
      },
      file,
    );
    assert.throws(() =>
      saveTriageRule({ match: 'x', group: 'defect', severity: 'major' }, file),
    );
    const [first] = triage(items, readTriageRules(file)).causes;
    assert.deepEqual(
      [first.keys[0], first.severity, first.autoSeverity, first.priority],
      ['A', 'critical', 'low', 'P0'],
    );
  });
});

test('a disabled element is a possible defect, a missing one still needs a check', () => {
  const group = (message: string) =>
    autoGroup(describeCause(message).title, message);
  assert.equal(
    group(
      'Error: Submit button should be enabled | last attempt: Element is disabled',
    ),
    'defect',
  );
  assert.equal(group(missing), 'check');
});

test('a failure that matches a known defect leaves the triage list', () => {
  const popup =
    'Confirmation popup should be visible | last attempt: Element is not visible | attempts: 3, elapsed: 15000ms, timeout: 15000ms';
  const result = triage([failed('F-01', popup), failed('F-02', popup)], [], {
    'F-01': { defect: 'DQ-1', note: 'Popup', match: 'Confirmation popup' },
  });
  assert.deepEqual(
    result.causes.map((cause) => [cause.group, cause.keys, cause.known]),
    [
      ['check', ['F-02'], undefined],
      ['known', ['F-01'], 'DQ-1'],
    ],
  );
});

test('the environment code comes from the message', () => {
  const cases: [string, string | undefined][] = [
    ['page.goto: net::ERR_CONNECTION_RESET', 'CONNECTION_RESET'],
    ['request failed: ECONNREFUSED 127.0.0.1', 'ECONNREFUSED'],
    ['HTTP 503 from the server', 'HTTP 503'],
    ['page.goto: Timeout 15000ms exceeded', 'timeout'],
    ['Table rows should have 2 element(s)', undefined],
  ];
  for (const [message, code] of cases)
    assert.equal(environmentCode(message), code, message);
});
