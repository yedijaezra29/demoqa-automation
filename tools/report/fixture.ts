import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Envelope } from './messages.ts';
import { FAILURE_SCREENSHOT, SHOT_MEDIA_TYPE } from './payload.ts';

export const FIXTURE_FEATURES = [
  'web-tables',
  'droppable',
  'resizable',
  'practice-form',
];

const CAUSES: string[] = [
  'Error: Drop target should display "Dropped!" | last attempt: Expected "Dropped!", received "Drop Here" | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  'Error: Value for Mobile should display "0812345678" | last attempt: Expected "0812345678", received "0812345679" | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  'Error: Box should be 200 × 200 px | last attempt: Expected 200 × 200, received 215 × 200 | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  'Error: Table rows should have 2 element(s) | last attempt: Expected 2, received 3 | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  'Error: Submit button should be disabled | last attempt: Element is enabled | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  'Error: page.goto: net::ERR_CONNECTION_RESET at https://demoqa.com/webtables',
  'Error: page.goto: net::ERR_NAME_NOT_RESOLVED at https://demoqa.com/droppable',
  'Error: Confirmation popup should be visible | last attempt: Element is not visible | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  'Error: Row for user test{n}@example.com should be visible | last attempt: Element is not visible | attempts: 48, elapsed: 5000ms, timeout: 5000ms',
  "locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Submit' })",
  "locator.fill: Timeout 15000ms exceeded.\nCall log:\n  - waiting for getByPlaceholder('First Name')",
  'Error: function timed out, ensure the promise resolves within 60000 milliseconds',
];

const STEPS = [
  'Given the user opens the page',
  'When the user fills in the form',
  'And the user submits it',
  'Then the page shows the result',
];

export interface FixtureOptions {
  total: number;
  start?: number;
  failRate?: number;
  seed?: number;
}

export function syntheticRun(
  root: string,
  {
    total,
    start = Date.UTC(2026, 10, 9, 1, 0, 0),
    failRate = 0.14,
    seed = 7,
  }: FixtureOptions,
): Envelope[] {
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const stamp = (time: number) => ({
    seconds: Math.floor(time / 1000),
    nanos: (time % 1000) * 1e6,
  });
  const shotsDir = join(root, 'reports/shots');
  mkdirSync(shotsDir, { recursive: true });
  for (const feature of FIXTURE_FEATURES) {
    mkdirSync(join(root, 'features', feature), { recursive: true });
    writeFileSync(join(root, 'features', feature, `${feature}.feature`), '');
  }

  const envelopes: Envelope[] = [
    {
      meta: {
        implementation: { name: 'cucumber-js', version: '12.9.0' },
        runtime: { name: 'node', version: '24' },
        os: { name: 'darwin' },
        cpu: { name: 'arm64' },
      },
    },
    {
      hook: {
        id: 'hook-shot',
        name: FAILURE_SCREENSHOT,
        type: 'AFTER_TEST_CASE',
      },
    },
    { testRunStarted: { timestamp: stamp(start) } },
  ];
  const perFeature = Math.ceil(total / FIXTURE_FEATURES.length);
  let clock = start;
  let shot = 0;

  for (let index = 0; index < total; index++) {
    const feature = FIXTURE_FEATURES[Math.floor(index / perFeature)];
    const number = (index % perFeature) + 1;
    const code = `${feature.replace('-', '').toUpperCase()}-${String(number).padStart(2, '0')}`;
    const uri = `features/${feature}/${feature}.feature#${index}`;
    const scenario = `scenario-${index}`;
    const steps = STEPS.map((text, step) => ({
      id: `ps-${index}-${step}`,
      text,
      astNodeIds: [`gs-${index}-${step}`],
    }));
    envelopes.push(
      {
        gherkinDocument: {
          uri,
          feature: {
            name: feature
              .replace('-', ' ')
              .replace(/^\w/, (char) => char.toUpperCase()),
            description: '',
            tags: [],
            children: [
              {
                scenario: {
                  id: scenario,
                  description: '',
                  location: { line: index + 3 },
                  steps: STEPS.map((text, step) => ({
                    id: `gs-${index}-${step}`,
                    keyword: text.split(' ')[0] + ' ',
                    text: text.split(' ').slice(1).join(' '),
                  })),
                },
              },
            ],
          },
        },
      },
      {
        pickle: {
          id: `pickle-${index}`,
          uri,
          name: `Sample ${feature} scenario ${number}`,
          astNodeIds: [scenario],
          tags: [{ name: `@${code}` }],
          steps: steps.map((step) => ({
            ...step,
            text: step.text.split(' ').slice(1).join(' '),
          })),
        },
      },
      {
        testCase: {
          id: `tc-${index}`,
          pickleId: `pickle-${index}`,
          testSteps: [
            ...steps.map((step, position) => ({
              id: `ts-${index}-${position}`,
              pickleStepId: step.id,
            })),
            { id: `ts-${index}-hook`, hookId: 'hook-shot' },
          ],
        },
      },
    );
    const outcome = random();
    const skipped = outcome > 0.98;
    const failed = !skipped && outcome < failRate;
    const cause = Math.floor(Math.pow(random(), 1.7) * CAUSES.length);
    const message = CAUSES[cause].replace('{n}', String(10000 + index));
    const failAt = 1 + Math.floor(random() * 3);
    const started = `run-${index}`;
    envelopes.push({
      testCaseStarted: {
        id: started,
        testCaseId: `tc-${index}`,
        attempt: 0,
        timestamp: stamp(clock),
      },
    });
    for (let position = 0; position <= STEPS.length; position++) {
      const id =
        position === STEPS.length
          ? `ts-${index}-hook`
          : `ts-${index}-${position}`;
      const status = skipped
        ? 'SKIPPED'
        : !failed || position < failAt || position === STEPS.length
          ? 'PASSED'
          : position === failAt
            ? 'FAILED'
            : 'SKIPPED';
      const took =
        status === 'SKIPPED' ? 0 : 1500 + Math.floor(random() * 4000);
      envelopes.push({
        testStepStarted: {
          testCaseStartedId: started,
          testStepId: id,
          timestamp: stamp(clock),
        },
      });
      if (position === STEPS.length && failed) {
        shot++;
        const file = `${String(shot).padStart(5, '0')}.svg`;
        writeFileSync(
          join(shotsDir, file),
          screen(code, message.split('\n')[0]),
        );
        envelopes.push({
          attachment: {
            testCaseStartedId: started,
            testStepId: id,
            mediaType: SHOT_MEDIA_TYPE,
            contentEncoding: 'IDENTITY',
            fileName: FAILURE_SCREENSHOT,
            body: JSON.stringify({
              file: `shots/${file}`,
              mediaType: 'image/svg+xml',
            }),
            timestamp: stamp(clock),
          },
        });
      }
      clock += took;
      envelopes.push({
        testStepFinished: {
          testCaseStartedId: started,
          testStepId: id,
          timestamp: stamp(clock),
          testStepResult: {
            status,
            duration: stamp(took),
            ...(status === 'FAILED'
              ? {
                  message: `${message}\n    at Object.<anonymous> (features/${feature}/${feature}.steps.ts:${20 + position}:5)`,
                  exception: {
                    type: /^(\w+Error):/.exec(message)?.[1] ?? 'Error',
                    message,
                  },
                }
              : {}),
          },
        },
      });
    }
    envelopes.push({
      testCaseFinished: {
        testCaseStartedId: started,
        timestamp: stamp(clock),
        willBeRetried: false,
      },
    });
  }
  envelopes.push({
    testRunFinished: { success: false, timestamp: stamp(clock) },
  });
  return envelopes;
}

function screen(code: string, message: string): string {
  const safe = message.replace(/[<&>"]/g, ' ').slice(0, 90);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#f3f5f9"/><rect width="1280" height="70" fill="#0f1e45"/><text x="40" y="45" font-family="sans-serif" font-size="28" fill="#fff">Sample screen</text><rect x="320" y="220" width="640" height="300" rx="16" fill="#fff" stroke="#d5d9e2"/><text x="360" y="300" font-family="sans-serif" font-size="34" fill="#b42318">${code}</text><text x="360" y="360" font-family="sans-serif" font-size="18" fill="#0f1e45">${safe}</text></svg>`;
}
