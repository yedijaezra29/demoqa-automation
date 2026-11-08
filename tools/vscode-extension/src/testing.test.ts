import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
  compile,
  generateMessages,
} from '@cucumber/gherkin';
import {
  IdGenerator,
  SourceMediaType,
  type Envelope,
  type GherkinDocument,
} from '@cucumber/messages';

import { installTestingExtension } from '../../vscode/extension-install.ts';
import {
  catalog,
  parseDocument,
  parseFeature,
  scenarios,
  type TestNode,
} from './catalog.ts';
import {
  commandFor,
  inDirectory,
  quote,
  titlePattern,
  validTagInput,
} from './commands.ts';
import { fileHolders, IDLE_MS } from './holders.ts';
import { RunReader, type Listener, type Status } from './messages.ts';
import { NdjsonTail, READ_SIZE } from './tail.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

function checkDocument(document: GherkinDocument, file: string): void {
  const parsed = parseDocument(document, file);
  if (!document.feature) {
    assert.equal(parsed, undefined);
    return;
  }
  assert.ok(parsed);
  assert.equal(parsed.line, document.feature.location.line);
  const lines = new Map<string, number>();
  const keywords = new Map<string, string>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    if (typeof item.id === 'string' && item.location) {
      lines.set(item.id, (item.location as { line: number }).line);
      if (typeof item.keyword === 'string') keywords.set(item.id, item.keyword);
    }
    for (const child of Object.values(item)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  };
  visit(document.feature);
  const pickles = compile(document, file, IdGenerator.incrementing());
  const actual = scenarios(parsed);
  assert.equal(actual.length, pickles.length, file);
  for (const [index, pickle] of pickles.entries()) {
    const scenario = actual[index];
    assert.equal(scenario.name, pickle.name);
    assert.equal(scenario.line, lines.get(pickle.astNodeIds[0]));
    assert.deepEqual(
      scenario.children.map((step) => step.line),
      pickle.steps.map((step) => lines.get(step.astNodeIds[0])),
    );
    assert.deepEqual(
      scenario.children.map((step) => step.label),
      pickle.steps.map(
        (step) => `${keywords.get(step.astNodeIds[0])}${step.text}`,
      ),
    );
  }
}

test('every feature matches the gherkinDocument and pickles from the Gherkin compiler', () => {
  const features = catalog(root);
  assert.ok(features.length > 0);
  for (const feature of features) {
    const source = readFileSync(join(root, feature.file), 'utf8');
    const envelopes = generateMessages(
      source,
      feature.file,
      SourceMediaType.TEXT_X_CUCUMBER_GHERKIN_PLAIN,
      {
        newId: IdGenerator.incrementing(),
        includeSource: false,
        includeGherkinDocument: true,
        includePickles: true,
      },
    );
    const document = envelopes.find(
      (event) => event.gherkinDocument,
    )?.gherkinDocument;
    assert.ok(document, feature.file);
    checkDocument(document, feature.file);
  }
  const report = join(root, 'reports/messages.ndjson');
  if (existsSync(report)) {
    for (const line of readFileSync(report, 'utf8').split('\n')) {
      if (!line.startsWith('{"gherkinDocument"')) continue;
      const document = (JSON.parse(line) as Envelope).gherkinDocument;
      if (document) checkDocument(document, document.uri ?? '');
    }
  }
});

test('feature and Rule Backgrounds, Outline, Examples tags, and a Rule without a Background', () => {
  const source = `@demo @menu
Feature: Backgrounds
  Background:
    Given buka aplikasi
  @alur
  Rule: Alur utama
    Background:
      Given buka menu
    @VA-01
    Scenario Outline: Nilai <angka>
      When isi <angka>
      Then hasil <angka>
      @varian
      Examples:
        | angka |
        | satu |
        | dua |
  Rule: Tanpa background
    Scenario: Mandiri
      Then selesai
`;
  const document = new Parser(
    new AstBuilder(IdGenerator.incrementing()),
    new GherkinClassicTokenMatcher(),
  ).parse(source);
  checkDocument(document, 'features/x.feature');
  const feature = parseFeature(source, 'features/x.feature')!;
  assert.deepEqual(
    feature.children.map((node) => node.kind),
    ['scenario', 'scenario', 'scenario'],
  );
  const all = scenarios(feature);
  assert.equal(all.length, 3);
  assert.equal(new Set(all.map((node) => node.id)).size, 3);
  assert.deepEqual(
    all[0].children.map((step) => step.label),
    [
      'Given buka aplikasi',
      'Given buka menu',
      'When isi satu',
      'Then hasil satu',
    ],
  );
  assert.ok(all[0].tags.includes('@varian'));
  assert.ok(all[0].tags.includes('@alur'));
  assert.equal(all[2].children.length, 2);
});

test('tag, feature, multi-item, and name commands use correct shell quoting', () => {
  const feature = catalog(root).find(
    (feature) => feature.featureTag === '@webtables',
  )!;
  const scenario = scenarios(feature).find(
    (node) => node.tcTag === '@WEBTABLES-01',
  )!;
  assert.equal(
    commandFor([scenario], false),
    "npm run test:raw -- --tags '@WEBTABLES-01'",
  );
  assert.equal(
    commandFor([feature], true),
    "npm.cmd run test:raw -- --tags '@webtables'",
  );
  assert.equal(
    commandFor([scenario, feature], false),
    "npm run test:raw -- --tags '@WEBTABLES-01 or @webtables'",
  );
  const dangerous = 'judul \' " & % $(touch /tmp/never) `whoami` <nilai>';
  const untagged: TestNode = {
    ...scenario,
    id: 'untagged',
    tcTag: undefined,
    name: dangerous,
    children: [],
  };
  const text = commandFor([scenario, untagged], false);
  assert.match(text, /--tags '@WEBTABLES-01 or @webtables'/);
  assert.match(text, /--name '/);
  assert.ok(!text.includes('$(touch'));
  assert.ok(!text.includes('`whoami`'));
  assert.equal(quote("a'b", false), "'a'\\''b'");
  assert.equal(quote("a'b‘c’d‚e‛f", true), "'a''b‘‘c’’d‚‚e‛‛f'");
  assert.equal(quote('" & % $( ) `', false), "'\" & % $( ) `'");
  assert.equal(titlePattern('<value>'), '.*');
  assert.throws(() => quote('x\ny', false));
  assert.equal(
    inDirectory('npm test', "/tmp/a'b", undefined, false),
    "cd '/tmp/a'\\''b' && npm test",
  );
  assert.equal(
    inDirectory('npm.cmd test', "C:\\a'b", undefined, true),
    "Set-Location -LiteralPath 'C:\\a''b'; npm.cmd test",
  );
  assert.equal(inDirectory('npm test', '/repo', '/repo', false), 'npm test');
  assert.ok(validTagInput('@LOGIN-01 or (@LOGIN-02 and not @smoke)'));
  for (const value of [
    'login',
    '@x; rm',
    "@x'",
    '@x"',
    '@x & whoami',
    '@x %PATH%',
    '@x $(whoami)',
    '@x `id`',
    '@x.abc',
  ])
    assert.equal(validTagInput(value), false, value);
});

test('tail reads byte by byte, skips large attachments, and recovers from rewrites and missing files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-tail-'));
  try {
    const file = join(dir, 'messages.ndjson');
    const received: unknown[] = [];
    let resets = 0;
    const reader = new NdjsonTail(
      file,
      (event) => received.push(event),
      () => resets++,
      1,
    );
    reader.poll();
    writeFileSync(
      file,
      '{"value":"é🙂"}\nnot-json\n{"attachment":{"body":"' +
        'A'.repeat(200) +
        '"}}\n{"next":1}',
    );
    reader.poll();
    assert.equal(reader.caughtUp, false);
    for (let i = 0; i < 400; i++) reader.poll();
    assert.deepEqual(received, [{ value: 'é🙂' }]);
    assert.equal(reader.caughtUp, true);
    appendFileSync(file, '\n');
    for (let i = 0; i < 20; i++) reader.poll();
    assert.deepEqual(received, [{ value: 'é🙂' }, { next: 1 }]);
    const replaced = '{"rewritten":true}\n' + '{"pad":1}\n'.repeat(80);
    writeFileSync(file, replaced);
    for (let i = 0; i < replaced.length + 5; i++) reader.poll();
    assert.ok(resets >= 1);
    assert.ok(
      received.some((event) => (event as { rewritten?: boolean }).rewritten),
    );
    rmSync(file);
    reader.poll();
    writeFileSync(file, '{"recreated":true}\n');
    for (let i = 0; i < 30; i++) reader.poll();
    assert.deepEqual(received.at(-1), { recreated: true });
    assert.equal(READ_SIZE, 4 * 1024 * 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('replay maps Outline and Background to items, and the final status follows retries', () => {
  const feature = catalog(root).find(
    (feature) => feature.featureTag === '@webtables',
  )!;
  const document = new Parser(
    new AstBuilder(IdGenerator.incrementing()),
    new GherkinClassicTokenMatcher(),
  ).parse(readFileSync(join(root, feature.file), 'utf8'));
  document.uri = feature.file;
  const pickles = compile(document, feature.file, IdGenerator.incrementing());
  const selected = pickles[1];
  const expected = scenarios(feature)[1];
  const statuses = new Map<string, Status>();
  const steps: string[] = [];
  let finished = 0;
  const listener: Listener = {
    runStarted() {},
    caseStarted(id) {
      assert.equal(id, expected.id);
    },
    stepFinished(result) {
      if (result.step) steps.push(result.step);
    },
    caseFinished(id, status, _duration, retry) {
      if (!retry) statuses.set(id, status);
    },
    runFinished() {
      finished++;
    },
  };
  const reader = new RunReader(root, listener);
  reader.accept({ gherkinDocument: document });
  reader.accept({ pickle: selected });
  reader.accept({
    testCase: {
      id: 'c',
      pickleId: selected.id,
      testSteps: selected.steps.map((step, i) => ({
        id: `t${i}`,
        pickleStepId: step.id,
      })),
    },
  });
  reader.accept({ testRunStarted: {} });
  for (const attempt of [0, 1]) {
    reader.accept({
      testCaseStarted: {
        id: `r${attempt}`,
        testCaseId: 'c',
        timestamp: { seconds: 0, nanos: 0 },
      },
    });
    for (const i of selected.steps.keys())
      reader.accept({
        testStepFinished: {
          testCaseStartedId: `r${attempt}`,
          testStepId: `t${i}`,
          testStepResult: {
            status: attempt ? 'PASSED' : 'FAILED',
            duration: { seconds: 0, nanos: 0 },
            message: 'label check failed',
          },
        },
      });
    reader.accept({
      testCaseFinished: {
        testCaseStartedId: `r${attempt}`,
        timestamp: { seconds: 1, nanos: 0 },
        willBeRetried: !attempt,
      },
    });
  }
  reader.accept({ testRunFinished: {} });
  assert.deepEqual([...statuses], [[expected.id, 'PASSED']]);
  assert.deepEqual(
    steps.slice(0, selected.steps.length),
    expected.children.map((step) => step.id),
  );
  assert.equal(finished, 1);
});

test('the full TC plan is announced before the first TC starts and holds for the whole run', () => {
  const feature = catalog(root).find(
    (feature) => feature.featureTag === '@webtables',
  )!;
  const document = new Parser(
    new AstBuilder(IdGenerator.incrementing()),
    new GherkinClassicTokenMatcher(),
  ).parse(readFileSync(join(root, feature.file), 'utf8'));
  document.uri = feature.file;
  const pickles = compile(
    document,
    feature.file,
    IdGenerator.incrementing(),
  ).slice(0, 2);
  const expected = scenarios(feature)
    .slice(0, 2)
    .map((node) => node.id);
  let planned: string[] | undefined;
  let starts = 0;
  let announcements = 0;
  const reader = new RunReader(root, {
    runStarted(ids) {
      planned = ids;
      announcements++;
      assert.equal(starts, 0);
    },
    caseStarted() {
      assert.deepEqual(planned, expected);
      starts++;
    },
    stepFinished() {
      assert.deepEqual(planned, expected);
    },
    caseFinished() {
      assert.deepEqual(planned, expected);
    },
    runFinished() {},
  });
  reader.accept({ gherkinDocument: document });
  for (const pickle of pickles) reader.accept({ pickle });
  reader.accept({ testRunStarted: {} });
  assert.equal(announcements, 0);
  for (const [i, pickle] of pickles.entries())
    reader.accept({
      testCase: {
        id: `c${i}`,
        pickleId: pickle.id,
        testSteps: pickle.steps.map((step, j) => ({
          id: `t${i}-${j}`,
          pickleStepId: step.id,
        })),
      },
    });
  for (const [i, pickle] of pickles.entries()) {
    reader.accept({
      testCaseStarted: {
        id: `r${i}`,
        testCaseId: `c${i}`,
        timestamp: { seconds: i, nanos: 0 },
      },
    });
    for (const j of pickle.steps.keys())
      reader.accept({
        testStepFinished: {
          testCaseStartedId: `r${i}`,
          testStepId: `t${i}-${j}`,
          testStepResult: {
            status: 'PASSED',
            duration: { seconds: 0, nanos: 0 },
          },
        },
      });
    reader.accept({
      testCaseFinished: {
        testCaseStartedId: `r${i}`,
        timestamp: { seconds: i + 1, nanos: 0 },
        willBeRetried: false,
      },
    });
  }
  reader.accept({ testRunFinished: {} });
  assert.equal(announcements, 1);
  assert.equal(starts, 2);
  assert.deepEqual(planned, expected);
});

test('the installer builds a standalone bundle and only replaces Demoqa extension versions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-extension-'));
  try {
    mkdirSync(join(dir, 'yedijaezra.demoqa-tests-0.1.0'));
    mkdirSync(join(dir, 'other-extension-1.0.0'));
    const other = {
      identifier: { id: 'other.extension' },
      version: '1.0.0',
      location: {
        $mid: 1,
        path: join(dir, 'other-extension-1.0.0'),
        scheme: 'file',
      },
      relativeLocation: 'other-extension-1.0.0',
    };
    writeFileSync(
      join(dir, 'extensions.json'),
      JSON.stringify([
        {
          identifier: { id: 'yedijaezra.demoqa-tests' },
          version: '0.1.0',
          location: {
            $mid: 1,
            path: join(dir, 'yedijaezra.demoqa-tests-0.1.0'),
            scheme: 'file',
          },
          relativeLocation: 'yedijaezra.demoqa-tests-0.1.0',
          metadata: { installedTimestamp: 1 },
        },
        other,
      ]),
    );
    const { version } = JSON.parse(
      readFileSync(join(root, 'tools/vscode-extension/package.json'), 'utf8'),
    );
    writeFileSync(
      join(dir, '.obsolete'),
      JSON.stringify({
        [`yedijaezra.demoqa-tests-${version}`]: true,
        'other-extension-0.9.0': true,
      }),
    );
    const destination = await installTestingExtension(root, dir);
    assert.ok(existsSync(join(destination, 'out/extension.js')));
    assert.ok(existsSync(join(destination, 'package.json')));
    assert.ok(!existsSync(join(dir, 'yedijaezra.demoqa-tests-0.1.0')));
    assert.ok(existsSync(join(dir, 'other-extension-1.0.0')));
    const registry = JSON.parse(
      readFileSync(join(dir, 'extensions.json'), 'utf8'),
    );
    const own = registry.filter(
      (entry: any) => entry.identifier.id === 'yedijaezra.demoqa-tests',
    );
    assert.equal(own.length, 1);
    assert.equal(own[0].version, version);
    assert.equal(own[0].location.path, destination);
    assert.equal(own[0].relativeLocation, `yedijaezra.demoqa-tests-${version}`);
    assert.deepEqual(
      registry.find((entry: any) => entry.identifier.id === 'other.extension'),
      other,
    );
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.obsolete'), 'utf8')), {
      'other-extension-0.9.0': true,
    });
    const manifest = JSON.parse(
      readFileSync(join(destination, 'package.json'), 'utf8'),
    );
    assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
    assert.equal(manifest.capabilities.virtualWorkspaces, false);
    const bundled = readFileSync(join(destination, 'out/extension.js'), 'utf8');
    assert.ok(!/require\(["'](?:node:)?(?:https?|net|tls)["']\)/.test(bundled));
    assert.deepEqual(
      [...bundled.matchAll(/import_node_child_process\.(\w+)\)\((\w+)/g)].map(
        (match) => `${match[1]}(${match[2]}`,
      ),
      ['execFile(LSOF'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the installer rejects a broken extensions.json without overwriting it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-extension-'));
  try {
    mkdirSync(join(dir, 'yedijaezra.demoqa-tests-0.1.0'));
    writeFileSync(join(dir, 'extensions.json'), '[{rusak');
    await assert.rejects(
      installTestingExtension(root, dir),
      /extensions\.json/,
    );
    assert.equal(readFileSync(join(dir, 'extensions.json'), 'utf8'), '[{rusak');
    assert.ok(existsSync(join(dir, 'yedijaezra.demoqa-tests-0.1.0')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function loadPanel(dir: string, installed: string) {
  const intervals: (() => void)[] = [];
  const clock = { now: 0 };
  const handlers = new Map<string, (value: any) => void>();
  const timers: { callback: () => void; delay: number }[] = [];
  const disposables: { dispose(): unknown }[] = [];
  const runs: any[] = [];
  const terminals: any[] = [];
  let runHandler: (request: any, token: any) => Promise<void>;
  class Collection {
    values: any[] = [];
    constructor(private readonly owner?: any) {}
    replace(items: any[]): void {
      this.values = items;
      for (const item of items) item.parent = this.owner;
    }
    forEach(fn: (item: any) => void): void {
      this.values.forEach(fn);
    }
    get(id: string): any {
      return this.values.find((item) => item.id === id);
    }
  }
  const controller = {
    items: new Collection(),
    dispose() {},
    createTestItem(id: string, label: string, uri: any) {
      const item: any = { id, label, uri };
      item.children = new Collection(item);
      return item;
    },
    createRunProfile(
      _label: string,
      _kind: number,
      handler: typeof runHandler,
    ) {
      runHandler = handler;
      return { dispose() {} };
    },
    createTestRun() {
      const run = {
        ended: false,
        passedItems: [] as string[],
        enqueuedItems: [] as string[],
        enqueued(item: any) {
          run.enqueuedItems.push(item.id);
        },
        started() {},
        skipped() {},
        failed() {},
        appendOutput() {},
        passed(item: any) {
          run.passedItems.push(item.id);
        },
        end() {
          run.ended = true;
        },
      };
      runs.push(run);
      return run;
    },
  };
  const event = (name: string) => (callback: (value: any) => void) => {
    handlers.set(name, callback);
    return { dispose() {} };
  };
  const sdk = {
    tests: { createTestController: () => controller },
    TestRunProfileKind: { Run: 1 },
    Uri: { file: (file: string) => ({ fsPath: file }) },
    Range: class {
      constructor(..._args: any[]) {}
    },
    RelativePattern: class {
      constructor(..._args: any[]) {}
    },
    TestRunRequest: class {},
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: dir } }],
      createFileSystemWatcher: () => ({
        onDidCreate: event('create'),
        onDidChange: event('change'),
        onDidDelete: event('delete'),
        dispose() {},
      }),
    },
    window: {
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      onDidStartTerminalShellExecution: event('start'),
      onDidEndTerminalShellExecution: event('end'),
      onDidCloseTerminal: event('close'),
      showWarningMessage: async () => 'Stop the old run',
      showErrorMessage: async (message: string) => {
        throw new Error(message);
      },
      createTerminal: (options: any) => {
        const terminal = {
          options,
          commands: [] as string[],
          show() {},
          sendText(text: string) {
            terminal.commands.push(text);
          },
        };
        terminals.push(terminal);
        return terminal;
      },
    },
  };
  const module = { exports: {} as any };
  const require = createRequire(import.meta.url);
  runInNewContext(readFileSync(join(installed, 'out/extension.js'), 'utf8'), {
    module,
    exports: module.exports,
    require: (id: string) => (id === 'vscode' ? sdk : require(id)),
    process,
    Buffer,
    console,
    Date: { now: () => clock.now },
    setInterval(callback: () => void) {
      intervals.push(callback);
      return 1;
    },
    clearInterval() {},
    setTimeout(callback: () => void, delay: number) {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer: any) {
      const index = timers.indexOf(timer);
      if (index >= 0) timers.splice(index, 1);
    },
  });
  module.exports.activate({ subscriptions: disposables });
  return {
    controller,
    handlers,
    timers,
    intervals,
    clock,
    disposables,
    runs,
    terminals,
    runHandler: (request: any, token: any) => runHandler(request, token),
  };
}

test('the terminal lifecycle handles a large backlog, stale callbacks, concurrent runs, and Stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-panel-lifecycle-'));
  try {
    mkdirSync(join(dir, 'features'));
    mkdirSync(join(dir, 'reports'));
    writeFileSync(join(dir, 'cucumber.mjs'), 'export default {};');
    writeFileSync(
      join(dir, 'features/test.feature'),
      '@login\nFeature: Lifecycle\n  @LOGIN-01\n  Scenario: Example\n    Then ready\n',
    );
    const installed = await installTestingExtension(
      root,
      join(dir, 'extensions'),
    );
    const {
      controller,
      handlers,
      timers,
      disposables,
      runs,
      terminals,
      runHandler,
    } = loadPanel(dir, installed);
    const scenario = controller.items.values[0].children.values[0];
    const cancellations: (() => void)[] = [];
    const token = {
      isCancellationRequested: false,
      onCancellationRequested(callback: () => void) {
        cancellations.push(callback);
        return { dispose() {} };
      },
    };
    const first = runHandler({ include: [scenario] }, token);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(terminals.length, 1);
    assert.deepEqual({ ...terminals[0].options.env }, { TAGS: '' });
    const e = (value: object): string => JSON.stringify(value) + '\n';
    const report =
      e({
        gherkinDocument: {
          uri: 'features/test.feature',
          feature: {
            id: 'f',
            location: { line: 2 },
            children: [
              {
                scenario: {
                  id: 's',
                  location: { line: 4 },
                  steps: [{ id: 'st', location: { line: 5 } }],
                },
              },
            ],
          },
        },
      }) +
      e({
        pickle: {
          id: 'p',
          uri: 'features/test.feature',
          astNodeIds: ['s'],
          steps: [{ id: 'ps', astNodeIds: ['st'] }],
        },
      }) +
      e({
        testCase: {
          id: 'c',
          pickleId: 'p',
          testSteps: [{ id: 't', pickleStepId: 'ps' }],
        },
      }) +
      e({ testRunStarted: {} }) +
      e({
        testCaseStarted: {
          id: 'r',
          testCaseId: 'c',
          timestamp: { seconds: 0, nanos: 0 },
        },
      }) +
      e({ attachment: { body: 'x'.repeat(READ_SIZE + 256) } }) +
      e({
        testStepFinished: {
          testCaseStartedId: 'r',
          testStepId: 't',
          testStepResult: {
            status: 'PASSED',
            duration: { seconds: 0, nanos: 0 },
          },
        },
      }) +
      e({
        testCaseFinished: {
          testCaseStartedId: 'r',
          timestamp: { seconds: 1, nanos: 0 },
          willBeRetried: false,
        },
      }) +
      e({ testRunFinished: {} });
    writeFileSync(join(dir, 'reports/messages.ndjson'), report);
    handlers.get('end')!({ terminal: terminals[0] });
    timers.shift()!.callback();
    assert.equal(runs[0].ended, false);
    assert.ok(timers.some((timer) => timer.delay === 10));
    timers.shift()!.callback();
    await first;
    assert.ok(runs[0].passedItems.includes(scenario.id));
    assert.deepEqual(runs[0].enqueuedItems, [scenario.id]);
    assert.deepEqual(runs[0].passedItems, [scenario.id]);
    assert.equal(scenario.children.values[0].description, '✓ Passed');
    handlers.get('end')!({ terminal: terminals[0] });
    const second = runHandler({ include: [scenario] }, token);
    await new Promise((resolve) => setImmediate(resolve));
    timers.shift()!.callback();
    assert.equal(runs[1].ended, false, 'old callback must not end new run');
    await runHandler({ include: [scenario] }, token);
    assert.equal(terminals.length, 1, 'busy run must not start a second one');
    assert.deepEqual(terminals[0].commands.slice(2), ['\u0003']);
    assert.equal(runs.length, 2);
    cancellations.at(-1)!();
    assert.deepEqual(terminals[0].commands.slice(2), ['\u0003', '\u0003']);
    for (const disposable of disposables) disposable.dispose();
    await second;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a run without testRunFinished closes once no process holds the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-panel-stale-'));
  try {
    mkdirSync(join(dir, 'features'));
    mkdirSync(join(dir, 'reports'));
    writeFileSync(join(dir, 'cucumber.mjs'), 'export default {};');
    writeFileSync(
      join(dir, 'features/test.feature'),
      '@login\nFeature: Stale\n  @LOGIN-01\n  Scenario: Example\n    Then ready\n',
    );
    const messages = join(dir, 'reports/messages.ndjson');
    const e = (value: object): string => JSON.stringify(value) + '\n';
    writeFileSync(
      messages,
      e({
        gherkinDocument: {
          uri: 'features/test.feature',
          feature: {
            id: 'f',
            location: { line: 2 },
            children: [
              {
                scenario: {
                  id: 's',
                  location: { line: 4 },
                  steps: [{ id: 'st', location: { line: 5 } }],
                },
              },
            ],
          },
        },
      }) +
        e({
          pickle: {
            id: 'p',
            uri: 'features/test.feature',
            astNodeIds: ['s'],
            steps: [{ id: 'ps', astNodeIds: ['st'] }],
          },
        }) +
        e({
          testCase: {
            id: 'c',
            pickleId: 'p',
            testSteps: [{ id: 't', pickleStepId: 'ps' }],
          },
        }) +
        e({ testRunStarted: {} }) +
        e({
          testCaseStarted: {
            id: 'r',
            testCaseId: 'c',
            timestamp: { seconds: 0, nanos: 0 },
          },
        }),
    );
    const installed = await installTestingExtension(
      root,
      join(dir, 'extensions'),
    );
    const holder = spawn('tail', ['-f', messages], { stdio: 'ignore' });
    const settle = async (done: () => boolean): Promise<void> => {
      for (let i = 0; i < 100 && !done(); i++)
        await new Promise((resolve) => setTimeout(resolve, 50));
    };
    try {
      for (let i = 0; i < 100; i++) {
        if ((await fileHolders(messages))?.includes(holder.pid!)) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const { intervals, clock, disposables, runs, runHandler, terminals } =
        loadPanel(dir, installed);
      assert.equal(runs.length, 1);
      clock.now += IDLE_MS + 1;
      intervals[0]();
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(runs[0].ended, false, 'held file means the run is alive');
      holder.kill();
      await new Promise((resolve) => holder.once('exit', resolve));
      clock.now += IDLE_MS + 1;
      intervals[0]();
      await settle(() => runs[0].ended);
      assert.equal(runs[0].ended, true);
      const scenario = { id: 'features/test.feature:4' };
      void runHandler(
        { include: [scenario] },
        {
          isCancellationRequested: false,
          onCancellationRequested: () => ({ dispose() {} }),
        },
      );
      await settle(() => terminals.length > 0);
      assert.equal(terminals.length, 1, 'a closed run must not block Run');
      for (const disposable of disposables) disposable.dispose();
    } finally {
      holder.kill();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a run with shifted scenario lines reloads the catalog before queueing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demoqa-panel-shift-'));
  try {
    mkdirSync(join(dir, 'features'));
    mkdirSync(join(dir, 'reports'));
    writeFileSync(join(dir, 'cucumber.mjs'), 'export default {};');
    const feature = join(dir, 'features/test.feature');
    writeFileSync(
      feature,
      '@login\nFeature: Shift\n  @LOGIN-01\n  Scenario: Example\n    Then ready\n',
    );
    const installed = await installTestingExtension(
      root,
      join(dir, 'extensions'),
    );
    const { intervals, disposables, runs } = loadPanel(dir, installed);
    writeFileSync(
      feature,
      '@login\nFeature: Shift\n\n\n  @LOGIN-01\n  Scenario: Example\n    Then ready\n',
    );
    const e = (value: object): string => JSON.stringify(value) + '\n';
    writeFileSync(
      join(dir, 'reports/messages.ndjson'),
      e({
        gherkinDocument: {
          uri: 'features/test.feature',
          feature: {
            id: 'f',
            location: { line: 2 },
            children: [
              {
                scenario: {
                  id: 's',
                  location: { line: 6 },
                  steps: [{ id: 'st', location: { line: 7 } }],
                },
              },
            ],
          },
        },
      }) +
        e({
          pickle: {
            id: 'p',
            uri: 'features/test.feature',
            astNodeIds: ['s'],
            steps: [{ id: 'ps', astNodeIds: ['st'] }],
          },
        }) +
        e({
          testCase: {
            id: 'c',
            pickleId: 'p',
            testSteps: [{ id: 't', pickleStepId: 'ps' }],
          },
        }) +
        e({ testRunStarted: {} }) +
        e({
          testCaseStarted: {
            id: 'r',
            testCaseId: 'c',
            timestamp: { seconds: 0, nanos: 0 },
          },
        }),
    );
    intervals[0]();
    assert.deepEqual(runs.at(-1).enqueuedItems, ['features/test.feature:6']);
    for (const disposable of disposables) disposable.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
