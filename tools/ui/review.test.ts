import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DATA_FILES } from '../../test-data/data-files.ts';
import type { Plan } from './catalog.ts';
import {
  parseDataOverrides,
  prepareDataReview,
  redactDataReview,
} from './data-review.ts';
import { prepareReview, ProfileStore } from './profiles.ts';
import { Runner } from './runner.ts';
import { uiServer } from './server.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));

const FEATURE = 'features/droppable/droppable.feature';

const plan: Plan = {
  requested: [`${FEATURE}:3`],
  cases: [
    {
      id: `${FEATURE}:3`,
      file: FEATURE,
      line: 3,
      name: 'Drop the box',
      code: 'DROPPABLE-01',
      steps: ['the box is dropped'],
      tags: ['@DROPPABLE-01'],
    },
  ],
};

function workspace(): { root: string; clean: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'demoqa-review-'));
  for (const { file } of Object.values(DATA_FILES)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(repo, file), join(root, file));
  }
  mkdirSync(join(root, dirname(FEATURE)), { recursive: true });
  writeFileSync(
    join(root, FEATURE),
    'Feature: Droppable\n  @DROPPABLE-01\n  Scenario: Drop the box\n    Given the box is dropped\n',
  );
  return { root, clean: () => rmSync(root, { recursive: true, force: true }) };
}

test('the review lists only the data the selected tests read, and marks where each value comes from', () => {
  const env = workspace();
  try {
    const { review, files } = prepareDataReview(
      env.root,
      {},
      plan,
      { droppable: { '/acceptedText': 'Saved' }, resizable: { '/x': 1 } },
      { droppable: { '/emptyText/Simple': 'Now' } },
    );
    assert.deepEqual(
      review.sets.map((set) => set.name),
      ['droppable'],
    );
    assert.deepEqual(
      review.sets[0].fields.map(({ path, value, source }) => [
        path,
        value,
        source,
      ]),
      [
        ['/acceptedText', 'Saved', 'profile'],
        ['/emptyText/Simple', 'Now', 'run'],
        ['/emptyText/Accept', 'Drop here', 'workspace'],
      ],
    );
    assert.equal(review.ignoredProfile, 1);
    assert.deepEqual(JSON.parse(files.modified.droppable!), {
      acceptedText: 'Saved',
      emptyText: { Simple: 'Now', Accept: 'Drop here' },
    });
    assert.doesNotMatch(JSON.stringify(redactDataReview(review)), /Saved|Now/);
  } finally {
    env.clean();
  }
});

test('data values keep their type, locked fields stay locked, and malformed input is rejected', () => {
  const env = workspace();
  const change = (file: string, name: string, value: unknown, path: string) =>
    prepareDataReview(
      env.root,
      {},
      { ...plan, cases: [{ ...plan.cases[0], file }] },
      undefined,
      parseDataOverrides({ [name]: { [path]: value } }),
    );
  const form = 'features/practice-form/practice-form.feature';
  try {
    assert.throws(
      () => change(form, 'practice-form', 'May', '/student/dateOfBirth/year'),
      /Enter a number/,
    );
    assert.throws(
      () => change(form, 'practice-form', 'x.png', '/student/picture'),
      /not used by the selected tests/,
    );
    assert.throws(
      () => change(FEATURE, 'web-tables', 'x', '/userToDelete'),
      /not used by the selected tests/,
    );
    for (const input of [
      { unknown: { '/a': 'x' } },
      { droppable: { acceptedText: 'x' } },
      { droppable: { '/__proto__/x': 'x' } },
      { droppable: { '/acceptedText': null } },
    ])
      assert.throws(() => parseDataOverrides(input), /Check the test data/);
  } finally {
    env.clean();
  }
});

test('a profile stores only what was changed and can drop a setting again', () => {
  const env = workspace();
  try {
    const store = new ProfileStore(env.root);
    const { savedId } = store.change(
      {
        action: 'save',
        name: 'Visible browser',
        headless: false,
        data: { droppable: { '/acceptedText': 'Saved' } },
      },
      {},
    );
    assert.deepEqual(store.read(), [
      {
        id: savedId,
        name: 'Visible browser',
        headless: false,
        data: { droppable: { '/acceptedText': 'Saved' } },
      },
    ]);
    assert.throws(
      () =>
        store.change(
          { action: 'save', name: 'visible BROWSER', headless: true },
          {},
        ),
      /already exists/,
    );
    store.change(
      {
        action: 'save',
        id: savedId,
        name: 'Visible browser',
        removeFields: ['data:droppable:/acceptedText'],
      },
      {},
    );
    assert.equal(store.read()[0].data, undefined);
    assert.throws(
      () =>
        store.change(
          {
            action: 'save',
            id: savedId,
            name: 'Visible browser',
            removeFields: ['headless'],
          },
          {},
        ),
      /at least one setting/,
    );
    store.change({ action: 'delete', id: savedId }, {});
    assert.deepEqual(store.read(), []);
  } finally {
    env.clean();
  }
});

test('settings resolve run, then profile, then .env, and the revision follows every input', () => {
  const env = workspace();
  const key = Buffer.from('test');
  try {
    const store = new ProfileStore(env.root);
    const { savedId } = store.change(
      { action: 'save', name: 'Slow', timeout: 30000, browser: 'webkit' },
      {},
    );
    const review = (
      input: Record<string, unknown>,
      variables: NodeJS.ProcessEnv = { HEADLESS: 'false' },
    ) =>
      prepareReview(
        env.root,
        plan,
        input,
        store,
        { env: variables, dotenv: '' },
        key,
      );
    const { review: result, inputs } = review({
      profileId: savedId,
      browser: 'firefox',
    });
    assert.deepEqual(
      [
        result.settings.browser,
        result.settings.timeout,
        result.settings.headless,
      ],
      ['firefox', 30000, false],
    );
    assert.deepEqual(
      [result.sources.browser, result.sources.timeout, result.sources.headless],
      ['run', 'profile', 'workspace'],
    );
    assert.equal(inputs.overrides.DEFAULT_TIMEOUT, '30000');
    assert.equal(review({}).review.revision, review({}).review.revision);
    assert.notEqual(
      review({}).review.revision,
      review({ browser: 'firefox' }).review.revision,
    );
    assert.throws(
      () => review({}, { DEFAULT_TIMEOUT: 'soon' }),
      /Check DEFAULT_TIMEOUT/,
    );
  } finally {
    env.clean();
  }
});

test('the server starts only a reviewed run, and changed data reaches it through a temporary file', async () => {
  const env = workspace();
  execFileSync('git', ['init', '--quiet', env.root]);
  const script = join(env.root, 'fake.mjs');
  writeFileSync(
    script,
    `import {readFileSync, writeFileSync} from 'node:fs';
    writeFileSync('seen.json', JSON.stringify({file: process.env.DROPPABLE_DATA, data: JSON.parse(readFileSync(process.env.DROPPABLE_DATA, 'utf8')), headless: process.env.HEADLESS}));
    writeFileSync('reports/messages.ndjson', JSON.stringify({meta:{protocolVersion:'1'}})+'\\n');`,
  );
  const runner = new Runner(env.root, {
    lockFile: join(env.root, 'lock'),
    withReport: false,
    launch: (cwd, _args, overrides) =>
      fork(script, [], {
        cwd,
        execArgv: [],
        env: { ...process.env, ...overrides },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      }),
  });
  const { server } = uiServer(env.root, runner);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const { token } = (await (await fetch(base + '/api/catalog')).json()) as {
      token: string;
    };
    const post = async (path: string, body: object) => {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: {
          'X-Runner-Token': token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const input = {
      ids: plan.requested,
      headless: false,
      data: { droppable: { '/acceptedText': 'Edited value' } },
    };
    const unreviewed = await post('/api/run', input);
    assert.deepEqual(
      [unreviewed.status, unreviewed.body.code],
      [409, 'REVIEW_REQUIRED'],
    );
    const { revision } = (await post('/api/plan', { ...input, review: true }))
      .body.review;
    const changed = await post('/api/run', {
      ...input,
      headless: true,
      revision,
    });
    assert.equal(changed.status, 409);
    assert.equal(runner.busy, false);

    const started = await post('/api/run', { ...input, revision });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await runner.done;
    const seen = JSON.parse(readFileSync(join(env.root, 'seen.json'), 'utf8'));
    assert.equal(seen.data.acceptedText, 'Edited value');
    assert.equal(seen.headless, 'false');
    assert.equal(existsSync(seen.file), false);
    assert.doesNotMatch(JSON.stringify(runner.state.plan), /Edited value/);
    assert.match(
      readFileSync(join(env.root, DATA_FILES.droppable.file), 'utf8'),
      /Dropped!/,
    );
  } finally {
    await runner.done;
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    env.clean();
  }
});
