import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Envelope } from '@cucumber/messages';

import { LATEST_REPORT_NAME } from '../report/paths.ts';
import { installTasks } from '../vscode/setup.ts';
import { catalog, planRun, type Case, type Plan } from './catalog.ts';
import { Progress } from './progress.ts';
import { diagnosticState, messageLinks, sourceLink } from './diagnostics.ts';
import { Runner } from './runner.ts';
import { uiServer } from './server.ts';
import { SuiteStore } from './suites.ts';

const item = (id: string): Case => ({
  id,
  file: 'features/demo/demo.feature',
  line: Number(id.split(':').at(-1)),
  name: id,
  code: `DEMO-${id.split(':').at(-1)}`,
  steps: ['Check the result'],
  tags: [],
});

function fixture(): { root: string; clean: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-ui-test-'));
  mkdirSync(join(root, 'features/demo'), { recursive: true });
  writeFileSync(
    join(root, 'features/demo/demo.feature'),
    '@demo\nFeature: Local demo\n  @DEMO-01\n  Scenario: Check the result\n    Given a local result exists\n',
  );
  return { root, clean: () => rmSync(root, { recursive: true, force: true }) };
}

function writeLocalReport(root: string): void {
  const dir = join(root, 'reports/2026-11-09/test-report-demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'test-report-demo.html'), '<h1>Local fixture</h1>');
  writeFileSync(
    join(root, 'reports', LATEST_REPORT_NAME),
    JSON.stringify({
      dir: '2026-11-09/test-report-demo',
      html: 'test-report-demo.html',
    }),
  );
}

test('run plan keeps the selection order, drops duplicates, and rejects unknown IDs', () => {
  const cases = [item('demo:10'), item('demo:20'), item('demo:30')];
  const plan = planRun({ cases }, ['demo:30', 'demo:10', 'demo:30']);
  assert.deepEqual(
    plan.cases.map((entry) => entry.id),
    ['demo:30', 'demo:10'],
  );
  assert.throws(() => planRun({ cases }, ['hilang:99']), /not found/);
  assert.throws(() => planRun({ cases }, []), /at least one/);
  assert.throws(() => planRun({ cases }, 'demo:10'), /at least one/);
});

test('a failed After hook marks the test FAILED even when every step PASSED', () => {
  const progress = new Progress([item('features/demo/demo.feature:4')]);
  const send = (event: unknown): void => progress.accept(event as Envelope);
  send({
    gherkinDocument: {
      feature: {
        children: [
          { scenario: { id: 'ast', location: { line: 4 }, examples: [] } },
        ],
      },
    },
  });
  send({
    pickle: {
      id: 'p',
      uri: 'features\\demo\\demo.feature',
      astNodeIds: ['ast'],
      steps: [{ id: 's' }],
    },
  });
  send({
    testCase: {
      id: 't',
      pickleId: 'p',
      testSteps: [{ id: 'ts', pickleStepId: 's' }, { id: 'hook' }],
    },
  });
  send({ testCaseStarted: { id: 'start', testCaseId: 't' } });
  send({
    testStepFinished: {
      testCaseStartedId: 'start',
      testStepId: 'ts',
      testStepResult: { status: 'PASSED' },
    },
  });
  send({
    testStepFinished: {
      testCaseStartedId: 'start',
      testStepId: 'hook',
      testStepResult: {
        status: 'FAILED',
        message: 'Deferred check failed',
      },
    },
  });
  send({ testCaseFinished: { testCaseStartedId: 'start' } });
  assert.equal(progress.cases[0].status, 'FAILED');
  assert.equal(progress.cases[0].steps[0].status, 'PASSED');
  assert.equal(progress.cases[0].error, 'Deferred check failed');
});

test('suites are saved to test-suites.json by scenario title, not by line number', () => {
  const env = fixture();
  try {
    writeFileSync(
      join(env.root, 'features/demo/demo.feature'),
      'Feature: Demo\n  @DEMO-01\n  Scenario: First\n    Given it exists\n  @DEMO-02\n  Scenario: Second\n    Given it exists\n',
    );
    const store = new SuiteStore(env.root, () => catalog(env.root));
    const [first, second] = catalog(env.root).cases.map((entry) => entry.id);
    const suite = store.save({
      name: 'Regression',
      ids: [second, first, second],
    });
    assert.deepEqual(store.read()[0].ids, [second, first]);
    const file = JSON.parse(
      readFileSync(join(env.root, 'test-suites.json'), 'utf8'),
    );
    assert.deepEqual(file.suites[0].entries[0], {
      feature: 'features/demo/demo.feature',
      name: 'Second',
      tag: '@DEMO-02',
    });
    assert.throws(
      () => store.save({ name: 'Regression', ids: [first] }),
      /already taken/,
    );
    store.save({ id: suite.id, name: 'Regression v2', ids: [first] });
    assert.deepEqual(
      store.read().map((entry) => [entry.name, entry.ids]),
      [['Regression v2', [first]]],
    );
    writeFileSync(
      join(env.root, 'features/demo/demo.feature'),
      'Feature: Demo\n\n  @DEMO-01\n  Scenario: First\n    Given it exists\n',
    );
    assert.deepEqual(store.read()[0].ids, ['features/demo/demo.feature:4']);
    store.save({ name: 'Missing', ids: ['features/demo/demo.feature:4'] });
    writeFileSync(
      join(env.root, 'features/demo/demo.feature'),
      'Feature: Demo\n  @DEMO-01\n  Scenario: First renamed\n    Given it exists\n',
    );
    assert.equal(store.read()[1].missing[0].name, 'First');
    store.remove('Missing');
    store.remove('Regression v2');
    assert.deepEqual(store.read(), []);
    writeFileSync(join(env.root, 'test-suites.json'), '{}');
    assert.throws(() => store.read(), /not valid/);
  } finally {
    env.clean();
  }
});
test("tasks keep the user's own tasks and always use the workspace cwd", () => {
  const env = fixture();
  try {
    mkdirSync(join(env.root, '.vscode'));
    writeFileSync(
      join(env.root, '.vscode/tasks.json'),
      JSON.stringify({
        version: '2.0.0',
        tasks: [{ label: 'Build tim' }],
        inputs: [{ id: 'tim' }],
      }),
    );
    const path = installTasks(env.root);
    installTasks(env.root);
    const result = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(result.tasks.length, 8);
    assert.equal(result.tasks[0].label, 'Build tim');
    assert.equal(result.inputs[0].id, 'tim');
    assert(
      result.tasks
        .slice(1)
        .every(
          (task: { type: string; options: { cwd: string } }) =>
            task.type === 'process' &&
            task.options.cwd === '${workspaceFolder}',
        ),
    );
  } finally {
    env.clean();
  }
});

test('Stop waits for the child to exit, builds no partial report, and keeps the full CLI log', async () => {
  const env = fixture();
  const lockFile = join(env.root, 'shared.lock');
  let releaseReport!: () => void;
  const reportGate = new Promise<void>((resolveGate) => {
    releaseReport = resolveGate;
  });
  const script = join(env.root, 'fake.mjs');
  writeFileSync(
    script,
    `import {writeFileSync} from 'node:fs';
    writeFileSync('reports/messages.ndjson', JSON.stringify({meta:{protocolVersion:'1'}})+'\\n');
    process.on('SIGINT',()=>{ console.log('SIGINT received, browser closed'); setTimeout(()=>process.exit(0),180); });
    process.on('message',m=>{if(m.type==='runner-stop')process.emit('SIGINT');});
    console.log('x'.repeat(55000)); console.log('ready'); setInterval(()=>{},1000);`,
  );
  let proc: ReturnType<typeof fork> | undefined;
  let output = '';
  const runner = new Runner(env.root, {
    lockFile,
    output: (text) => {
      output += text;
    },
    launch: (root) => {
      proc = fork(script, [], {
        cwd: root,
        execArgv: [],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      return proc;
    },
    report: async () => {
      await reportGate;
      writeLocalReport(env.root);
      return 0;
    },
  });
  const plan: Plan = {
    requested: ['features/demo/demo.feature:4'],
    cases: [item('features/demo/demo.feature:4')],
  };
  try {
    runner.start(plan);
    await once(proc!.stdout!, 'data');
    assert.throws(
      () => new Runner(env.root, { lockFile }).start(plan),
      /Another runner is active/,
    );
    runner.stop();
    assert.equal(runner.state.phase, 'stopping');
    assert(existsSync(lockFile));
    await runner.done;
    assert.equal(runner.state.phase, 'stopped');
    assert.equal(runner.state.cases[0].status, 'INTERRUPTED');
    assert.equal(runner.state.report, false);
    assert(output.length > 55000);
    assert(output.includes('SIGINT received, browser closed'));
    assert.equal(existsSync(lockFile), false);
  } finally {
    releaseReport();
    proc?.kill();
    await runner.done;
    env.clean();
  }
});

test('the lock stays until the run report is built', async () => {
  const env = fixture();
  const lockFile = join(env.root, 'lock');
  let releaseReport!: () => void;
  let reportStarted!: () => void;
  const started = new Promise<void>((resolveStarted) => {
    reportStarted = resolveStarted;
  });
  const gate = new Promise<void>((resolveGate) => {
    releaseReport = resolveGate;
  });
  const script = join(env.root, 'finish.mjs');
  writeFileSync(
    script,
    "import {writeFileSync} from 'node:fs';writeFileSync('reports/messages.ndjson',JSON.stringify({meta:{protocolVersion:'1'}})+'\\n');",
  );
  const runner = new Runner(env.root, {
    lockFile,
    launch: (root) =>
      fork(script, [], {
        cwd: root,
        execArgv: [],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      }),
    report: async () => {
      reportStarted();
      await gate;
      writeLocalReport(env.root);
      return 0;
    },
  });
  try {
    const plan = planRun(catalog(env.root), [catalog(env.root).cases[0].id]);
    runner.start(plan);
    await started;
    assert.equal(runner.state.phase, 'reporting');
    assert.throws(
      () => new Runner(env.root, { lockFile }).start(plan),
      /Another runner is active/,
    );
    releaseReport();
    await runner.done;
    assert.equal(runner.state.report, true);
    assert.equal(existsSync(lockFile), false);
  } finally {
    releaseReport();
    await runner.done;
    env.clean();
  }
});

test('the plugin limits the run even when the config paths select every feature', async () => {
  const env = fixture();
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  try {
    writeFileSync(
      join(env.root, 'features/demo/demo.feature'),
      'Feature: Local fixture\n  @DEMO-01\n  Scenario: Selected\n    Given a local result exists\n  @DEMO-02\n  Scenario: Must not run\n    Given a local result exists\n',
    );
    mkdirSync(join(env.root, 'reports'));
    const source = catalog(env.root);
    writeFileSync(
      join(env.root, 'reports/ui-order.json'),
      JSON.stringify([source.cases[0].id]),
    );
    writeFileSync(
      join(env.root, 'cucumber.mjs'),
      "export default {paths:['features/**/*.feature'],import:['steps.mjs'],format:['message:reports/messages.ndjson']};",
    );
    const cucumber = pathToFileURL(
      join(repo, 'node_modules/@cucumber/cucumber/lib/index.js'),
    ).href;
    writeFileSync(
      join(env.root, 'steps.mjs'),
      `import {Given} from ${JSON.stringify(cucumber)}; Given('a local result exists',()=>{});`,
    );
    const proc = fork(
      join(repo, 'node_modules/@cucumber/cucumber/bin/cucumber-js'),
      [
        source.cases[0].id,
        '--dry-run',
        '--plugin',
        join(repo, 'tools/ui/order-plugin.ts'),
      ],
      {
        cwd: env.root,
        execArgv: [
          '--import',
          pathToFileURL(join(repo, 'node_modules/tsx/dist/esm/index.mjs')).href,
        ],
        env: { ...process.env, TAGS: '' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    let output = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    const [code] = await once(proc, 'close');
    assert.equal(code, 0, output);
    const events = readFileSync(
      join(env.root, 'reports/messages.ndjson'),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Envelope);
    assert.equal(events.filter((event) => event.testCaseStarted).length, 1);
  } finally {
    env.clean();
  }
});

test('an old lock is never cleared automatically, and a live child PID still blocks', () => {
  const env = fixture();
  try {
    const lockFile = join(env.root, 'lock');
    const plan = planRun(catalog(env.root), [catalog(env.root).cases[0].id]);
    writeFileSync(
      lockFile,
      JSON.stringify({ pid: 2147483647, childPid: process.pid, id: 'lama' }),
    );
    assert.throws(
      () => new Runner(env.root, { lockFile }).start(plan),
      /Another runner is active/,
    );
    writeFileSync(lockFile, JSON.stringify({ pid: 2147483647, id: 'lama' }));
    assert.throws(
      () => new Runner(env.root, { lockFile }).start(plan),
      /old run lock/,
    );
    assert(existsSync(lockFile));
  } finally {
    env.clean();
  }
});

test('the server rejects actions without a token, other origins, and arbitrary file paths', async () => {
  const env = fixture();
  execFileSync('git', ['init', '--quiet', env.root]);
  const runner = new Runner(env.root, { lockFile: join(env.root, 'lock') });
  const { server } = uiServer(env.root, runner);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address() as { port: number };
    const base = `http://127.0.0.1:${address.port}`;
    const response = await fetch(base + '/api/plan', {
      method: 'POST',
      body: '{}',
    });
    assert.equal(response.status, 403);
    assert.equal(
      (
        await fetch(base + '/api/state', {
          headers: { Origin: 'https://example.com' },
        })
      ).status,
      403,
    );
    const { token } = (await (await fetch(base + '/api/catalog')).json()) as {
      token: string;
    };
    for (const file of [
      '.env',
      '../../etc/passwd',
      'features/missing.feature',
    ]) {
      const opened = await fetch(base + '/api/open-source', {
        method: 'POST',
        headers: {
          'X-Runner-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file, line: 1 }),
      });
      assert.equal(opened.status, 400);
    }
    assert.equal((await fetch(base + '/.env')).status, 404);
    assert.equal((await fetch(base + '/report')).status, 404);
    assert.equal((await fetch(base + '/')).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    env.clean();
  }
});

test('the catalog uses Examples rows for an Outline, not the Outline title line', () => {
  const env = fixture();
  try {
    writeFileSync(
      join(env.root, 'features/demo/demo.feature'),
      'Feature: Demo\n  Scenario Outline: Baris <nilai>\n    Given nilai <nilai>\n    @DEMO-02\n    Examples:\n      | nilai |\n      | A |\n    @DEMO-03\n    Examples:\n      | nilai |\n      | B |\n',
    );
    assert.deepEqual(
      catalog(env.root).cases.map((entry) => ({
        line: entry.line,
        name: entry.name,
      })),
      [
        { line: 7, name: 'Baris A' },
        { line: 11, name: 'Baris B' },
      ],
    );
  } finally {
    env.clean();
  }
});

test('diagnostics show failure reasons and locations without changing the original message', () => {
  const root = fixture();
  try {
    const message =
      'Error: expect(locator).toHaveText(expected) failed\n\nLocator: locator(\'#output #name\')\nExpected: "Name:Budi"\nReceived: "Name:Andi"\n\n    at check (' +
      root.root +
      '/features/demo/demo.feature:4:2)';
    const original = {
      phase: 'finished' as const,
      report: false,
      log: 'Kode: features/demo/demo.feature:4\nKode: /etc/password.ts:3',
      cases: [
        {
          id: 'demo:4',
          status: 'FAILED',
          error: message,
          steps: [{ text: 'Check the name', status: 'FAILED', message }],
          screenshots: [],
        },
      ],
    };
    const state = diagnosticState(root.root, original);
    assert.deepEqual(state.cases[0].reasons, [
      'Text does not match',
      'Expected: "Name:Budi"',
      'Actual: "Name:Andi"',
      'Element: #output #name',
    ]);
    assert.equal(
      state.cases[0].links[0].label,
      'features/demo/demo.feature:4:2',
    );
    assert.equal(state.logLinks.length, 1);
    assert.equal(state.cases[0].error, message);
    assert.equal('reasons' in original.cases[0], false);
    assert.equal(sourceLink(root.root, '../../etc/password.ts', 3), undefined);
    assert.equal(sourceLink(root.root, '.env', 3), undefined);
    assert.equal(sourceLink(root.root, 'src/core.ts', -1), undefined);
    assert.equal(
      sourceLink(root.root, 'features/missing.feature', 4)?.available,
      false,
    );
  } finally {
    root.clean();
  }
});
test('code links keep spaces and URL characters as part of the file name', () => {
  const env = fixture();
  try {
    const name = 'features/demo/nama #1 & 2.feature';
    writeFileSync(join(env.root, name), 'Feature: Lokal');
    const links = messageLinks(
      env.root,
      `    at Check (${join(env.root, name)}:12:3)`,
    );
    assert.equal(links.length, 1);
    assert.equal(links[0].location.available, true);
    assert(
      links[0].location.href.endsWith('nama%20%231%20%26%202.feature:12:3'),
    );
    assert.equal(
      messageLinks(env.root, 'https://example.com/src/evil.ts:3').length,
      0,
    );
  } finally {
    env.clean();
  }
});

test('the formatter keeps FAILED red and PASSED green on a pipe when colors are on', async () => {
  const env = fixture();
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  try {
    writeFileSync(
      join(env.root, 'features/demo/demo.feature'),
      'Feature: Local colors\n  Scenario: Passes\n    Given a passing example\n  Scenario: Fails\n    Given a failing example\n  Scenario: Skipped\n    Given a skipped example\n',
    );
    const cucumber = pathToFileURL(
      join(repo, 'node_modules/@cucumber/cucumber/lib/index.js'),
    ).href;
    writeFileSync(
      join(env.root, 'steps.mjs'),
      `import {Given} from '${cucumber}'; Given('a passing example', function(){}); Given('a failing example', function(){throw new Error('Local color fixture');}); Given('a skipped example', function(){return 'skipped';});`,
    );
    const run = async (colors: boolean): Promise<string> => {
      const childEnv = { ...process.env, FORCE_COLOR: colors ? '1' : '0' };
      const proc = fork(
        join(repo, 'node_modules/@cucumber/cucumber/bin/cucumber-js'),
        [
          'features/demo/demo.feature',
          '--import',
          'steps.mjs',
          '--format',
          join(repo, 'tools/report/progress-formatter.ts'),
        ],
        {
          cwd: env.root,
          execArgv: [
            '--import',
            pathToFileURL(join(repo, 'node_modules/tsx/dist/loader.mjs')).href,
          ],
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        },
      );
      let output = '';
      proc.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      proc.stderr!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      const [code] = await once(proc, 'close');
      assert.equal(code, 1);
      return output;
    };
    const colored = await run(true);
    assert.match(colored, /\u001b\[31m✘ FAILED/);
    assert.match(colored, /\u001b\[32m✔ PASSED/);
    assert.match(colored, /\u001b\[33m○ SKIPPED/);
    const plain = await run(false);
    assert.doesNotMatch(plain, /\u001b\[/);
    assert.match(plain, /✘ FAILED/);
    assert.match(plain, /✔ PASSED/);
  } finally {
    env.clean();
  }
});
