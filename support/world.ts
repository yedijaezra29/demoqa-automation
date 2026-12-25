import { rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { setWorldConstructor, World } from '@cucumber/cucumber';
import type { APIRequestContext, Page } from 'playwright';

import type {
  Account,
  ApiUser,
  BookStoreApi,
} from '../features/book-store-api/book-store-api.api.ts';
import type { DroppableTab } from '../features/droppable/droppable.locators.ts';
import type { UserField } from '../features/web-tables/web-tables.locators.ts';
import { env } from '../src/config/env.ts';
import type { APIReply } from '../src/core/APIAction.ts';
import { takeApiCalls } from '../src/core/api-calls.ts';
import type { RequiredField, User } from '../test-data/test-data.ts';
import {
  API_CALL_MEDIA_TYPE,
  FAILURE_SCREENSHOT,
  SHOT_MEDIA_TYPE,
} from '../tools/report/payload.ts';
import { SHOTS_DIR } from '../tools/report/paths.ts';

let shotCount = 0;

export class TestWorld extends World {
  page!: Page;

  rowsBefore = 0;

  addedUsers: User[] = [];

  rejectedUserField?: UserField;

  rejectedFormField?: RequiredField;

  droppableTab: DroppableTab = 'Simple';

  resizeCase = '';

  request!: APIRequestContext;

  bookStore!: BookStoreApi;

  apiAccount!: Account;

  apiUser!: ApiUser;

  apiReply!: APIReply;

  screenshotsInStep = 0;

  evidenceStep = false;

  failureCaptured = false;

  async screenshot(
    name: string,
    { fullPage = true, always = false } = {},
  ): Promise<void> {
    // @api scenarios run without a browser.
    if (!this.page) {
      return;
    }
    if (env.screenshot !== 'all' && !this.evidenceStep && !always) {
      return;
    }

    const image = await this.page.screenshot({ fullPage });

    // The message stream only holds the file name, so it stays small and quick to read.
    const file = `${String(++shotCount).padStart(5, '0')}.png`;
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(join(SHOTS_DIR, file), image);
    this.attach(JSON.stringify({ file: `shots/${file}` }), {
      mediaType: SHOT_MEDIA_TYPE,
      fileName: name,
    });
    this.screenshotsInStep++;
  }

  attachApiCalls(): void {
    for (const call of this.request ? takeApiCalls(this.request) : []) {
      this.attach(JSON.stringify(call), API_CALL_MEDIA_TYPE);
    }
  }

  async failureScreenshot(): Promise<void> {
    if (this.failureCaptured) {
      return;
    }
    try {
      await this.screenshot(FAILURE_SCREENSHOT, { always: true });
      this.failureCaptured = true;
    } catch (error) {
      this.log(
        `Could not take the failure screenshot: ${(error as Error).message.split('\n')[0]}`,
      );
    }
  }
}

export function clearShots(): void {
  rmSync(SHOTS_DIR, { recursive: true, force: true });
  shotCount = 0;
}

setWorldConstructor(TestWorld);
