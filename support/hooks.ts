import fs from 'node:fs/promises';
import path from 'node:path';

import {
  After,
  AfterAll,
  AfterStep,
  Before,
  BeforeAll,
  BeforeStep,
  Status,
  setDefaultTimeout,
} from '@cucumber/cucumber';

import { BookStoreApi } from '../features/book-store-api/book-store-api.api.ts';
import { env } from '../src/config/env.ts';
import { takeTextWarnings } from '../src/core/text-warnings.ts';
import { openApiClient } from '../src/utils/api-client.ts';
import { BrowserManager } from '../src/utils/browser.ts';
import { keepAwake } from '../src/utils/keep-awake.ts';
import { TEXT_WARNING_MEDIA_TYPE } from '../tools/report/payload.ts';
import {
  recordBrowserVersion,
  writeRunInfo,
} from '../tools/report/run-info.ts';
import { testData } from '../test-data/test-data.ts';
import { clearShots, type TestWorld } from './world.ts';

const OUTCOME_STEP = 'Outcome';

setDefaultTimeout(env.timeout * 4);

const browserManagers = new WeakMap<TestWorld, BrowserManager>();

BeforeAll(function () {
  keepAwake();
  clearShots();
});

Before(
  { name: 'Open browser', tags: 'not @api' },
  async function (this: TestWorld) {
    const manager = new BrowserManager();
    browserManagers.set(this, manager);
    this.page = await manager.start();
    recordBrowserVersion(manager.browserVersion());
  },
);

BeforeStep(function (this: TestWorld, { pickleStep }) {
  this.screenshotsInStep = 0;
  this.evidenceStep =
    env.screenshot === 'all' ||
    (env.screenshot === 'expected' && String(pickleStep.type) === OUTCOME_STEP);
});

AfterStep(async function (this: TestWorld, { pickleStep, result }) {
  if (result.status === Status.FAILED) {
    await this.failureScreenshot();
  }
  if (
    this.evidenceStep &&
    result.status === Status.PASSED &&
    this.screenshotsInStep === 0
  ) {
    await this.screenshot(pickleStep.text, { fullPage: false });
  }
  this.evidenceStep = false;
});

After(
  { name: 'Close browser', tags: 'not @api' },
  async function (this: TestWorld, { pickle, result }) {
    const manager = browserManagers.get(this);
    // The video file only gets its final path after the context closes.
    const video = this.page?.video();

    try {
      if (result?.status === Status.FAILED) {
        await this.failureScreenshot();
      }
      for (const warning of this.page ? takeTextWarnings(this.page) : []) {
        this.attach(JSON.stringify(warning), TEXT_WARNING_MEDIA_TYPE);
      }
    } finally {
      await manager?.stop();
      browserManagers.delete(this);
    }

    if (!video) {
      return;
    }

    await fs.mkdir('reports/videos', { recursive: true });
    await fs.rename(
      await video.path(),
      path.join('reports', 'videos', `${videoName(pickle)}.webm`),
    );
  },
);

Before(
  { name: 'Open API client', tags: '@api' },
  async function (this: TestWorld) {
    this.request = await openApiClient();
    this.bookStore = new BookStoreApi(this.request);
  },
);

AfterStep({ tags: '@api' }, function (this: TestWorld) {
  this.attachApiCalls();
});

After(
  { name: 'Delete API users', tags: '@api' },
  async function (this: TestWorld) {
    try {
      await this.bookStore?.deleteCreatedUsers(
        testData.bookStoreApi().token.success,
      );
    } finally {
      this.attachApiCalls();
      await this.request?.dispose();
    }
  },
);

AfterAll(function () {
  writeRunInfo();
});

function videoName(pickle: {
  name: string;
  tags: readonly { name: string }[];
}): string {
  const tag = pickle.tags
    .map((item) => item.name)
    .find((name) => /^@[A-Z]+-\d+$/i.test(name));
  const scenarioName = pickle.name
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, '_');

  return tag ? `${tag.slice(1)}_${scenarioName}` : scenarioName;
}
