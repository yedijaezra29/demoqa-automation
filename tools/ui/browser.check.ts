import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import {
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

import { chromium, type Page } from 'playwright';

import { Runner } from './runner.ts';
import { uiServer } from './server.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));

async function textIncludes(page: Page, selector: string, text: string) {
  await page.waitForFunction(
    ({ selector, text }) =>
      document.querySelector(selector)?.textContent?.includes(text),
    { selector, text },
  );
}

async function captureReview(page: Page, stage: string) {
  const folder = process.env.UI_CAPTURE_DIR;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  const originalViewport = page.viewportSize()!;
  const originalTheme = await page.locator('html').getAttribute('data-theme');
  for (const theme of ['light', 'dark']) {
    if ((await page.locator('html').getAttribute('data-theme')) !== theme)
      await page.locator('#theme').click();
    for (const width of [1470, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const id of ['selection', 'execution']) {
        await page.locator(`#${id}`).screenshot({
          path: join(folder, `${stage}-${id}-${theme}-${width}.png`),
          animations: 'disabled',
        });
      }
    }
  }
  await page.setViewportSize(originalViewport);
  if ((await page.locator('html').getAttribute('data-theme')) !== originalTheme)
    await page.locator('#theme').click();
}

test(
  'Chrome: catalogue, suites, run, recovery, keyboard, themes and responsive states',
  { timeout: 90000 },
  async () => {
    const browser = await chromium.launch({
      channel: process.env.UI_BROWSER || 'chrome',
      headless: true,
    });
    const root = mkdtempSync(join(tmpdir(), 'demoqa-ui-browser-'));
    mkdirSync(join(root, 'features/demo'), { recursive: true });
    mkdirSync(join(root, 'features/other'), { recursive: true });
    execFileSync('git', ['init', '--quiet', root]);
    writeFileSync(
      join(root, 'features/demo/demo.feature'),
      `Feature: Local UI fixture
  @DEMO-01
  Scenario: Fixture passes
    Given fixture passes
  @DEMO-02
  Scenario: Fixture fails
    Given fixture fails
  @DEMO-03
  Scenario: Fixture waits
    Given fixture waits
  @DEMO-04
  Scenario: Second fixture passes
    Given fixture passes
`,
    );
    writeFileSync(
      join(root, 'features/other/other.feature'),
      `Feature: Second fixture
  @OTHER-01
  Scenario: Standalone fixture
    Given fixture passes
`,
    );
    const cucumber = pathToFileURL(
      join(repo, 'node_modules/@cucumber/cucumber/lib/index.js'),
    ).href;
    writeFileSync(
      join(root, 'steps.mjs'),
      `import { Given } from ${JSON.stringify(cucumber)};
Given('fixture passes', () => { console.log('Fixture log: passes'); });
Given('fixture fails', () => { throw new Error('Local fixture failure'); });
Given('fixture waits', async () => { console.log('Fixture log: waits'); await new Promise(resolve => setTimeout(resolve, 4000)); });
`,
    );
    writeFileSync(
      join(root, 'cucumber.mjs'),
      "export default {paths:['features/**/*.feature'],import:['steps.mjs'],format:['message:reports/messages.ndjson']};",
    );
    const runner = new Runner(root, {
      lockFile: join(root, 'runner.lock'),
      launch: (cwd, args) =>
        fork(
          join(repo, 'node_modules/@cucumber/cucumber/bin/cucumber-js'),
          args.map((arg) =>
            arg.startsWith('./tools/') ? join(repo, arg) : arg,
          ),
          {
            cwd,
            execArgv: [
              '--import',
              pathToFileURL(join(repo, 'node_modules/tsx/dist/esm/index.mjs'))
                .href,
            ],
            env: {
              ...process.env,
              TAGS: '',
              FORCE_COLOR: '0',
            },
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          },
        ),
      report: async () => {
        writeFileSync(
          join(root, 'reports/test-report.html'),
          '<!doctype html><title>Fixture report</title><h1>Local report fixture</h1>',
        );
        return 0;
      },
    });
    const { server } = uiServer(root, runner);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: base,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const click = (id: string) => page.locator(`#${id}`).click();
    try {
      let releaseCatalog!: () => void;
      const catalogGate = new Promise<void>((resolve) => {
        releaseCatalog = resolve;
      });
      await page.route('**/api/catalog', async (route) => {
        await catalogGate;
        await route.continue();
      });
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await textIncludes(page, '#notice', 'Reading features');
      releaseCatalog();
      await textIncludes(page, '#catalog-count', '5 / 5');
      await page.unroute('**/api/catalog');
      await textIncludes(page, '#connection', 'connected');
      await page.keyboard.press('Tab');
      assert(
        await page
          .locator('.skip')
          .evaluate((el) => el === document.activeElement),
      );
      await page.keyboard.press('Enter');
      await click('guide-open');
      assert(await page.locator('#help-dialog').isVisible());
      await page.keyboard.press('Escape');
      await click('guide-dismiss');
      await click('help');
      await page.locator('#help-dialog [data-close-dialog]').click();
      await page.keyboard.press('/');
      assert(
        await page
          .locator('#search')
          .evaluate((el) => el === document.activeElement),
      );
      await page.locator('#search').fill('@DEMO-01 fixture');
      await textIncludes(page, '#catalog-count', '1 / 5');
      await click('expand-features');
      await page.locator('[data-preview]').click();
      await textIncludes(page, '#preview-steps', 'fixture passes');
      await page.locator('#preview-dialog [data-close-dialog]').click();
      await page.locator('[data-id][type=checkbox]').focus();
      await page.keyboard.press('Space');
      await textIncludes(page, '#plan-summary', '1 test will run');
      await click('copy-plan');
      const clipboard = await page.evaluate(() =>
        navigator.clipboard.readText(),
      );
      assert(clipboard.includes('DEMO-01') && !clipboard.includes('DEMO-02'));
      await page.locator('#plan-detail > summary').click();
      assert.equal(await page.locator('#plan-cases li').count(), 1);
      await click('reset-filters');
      await page
        .locator('[data-feature-filter="features/demo/demo.feature"]')
        .click();
      await textIncludes(page, '#catalog-count', '4 / 5');
      await page.locator('[data-feature-filter=""]').focus();
      await page.keyboard.press('Enter');
      await textIncludes(page, '#catalog-count', '5 / 5');
      await page
        .locator('[data-feature-filter="features/other/other.feature"]')
        .click();
      await textIncludes(page, '#catalog-count', '1 / 5');
      await click('select-visible');
      await textIncludes(page, '#selection-count', '2 selected');
      await page.locator('[data-move="1"][data-direction="-1"]').click();
      assert(
        (await page.locator('#chosen li').first().textContent())?.includes(
          'OTHER-01',
        ),
      );
      await page.locator('[data-move="0"][data-direction="1"]').click();
      await page.locator('[data-remove]').last().click();
      await click('undo-selection');
      await textIncludes(page, '#selection-count', '2 selected');
      await click('reset-filters');
      await page.locator('#selected-only').check();
      await textIncludes(page, '#catalog-count', '2 / 5');
      await click('reset-filters');
      await page.locator('#search').fill('DEMO-02');
      await click('select-visible');
      await textIncludes(page, '#selection-count', '3 selected');
      await click('expand-features');
      await page.locator('[data-preview]').click();
      await page.keyboard.press('Escape');
      await click('reset-filters');
      await click('expand-features');
      await page
        .locator('[data-feature="features/other/other.feature"]')
        .uncheck();
      await page
        .locator('[data-feature="features/other/other.feature"]')
        .check();
      await click('collapse-features');
      assert.equal(await page.locator('.feature[open]').count(), 0);
      await page.locator('#search').fill('no-such-result');
      await textIncludes(page, '#features', 'No tests match');
      await click('reset-filters');
      await click('save-suite');
      await textIncludes(page, '#notice', 'suite name');
      await page.locator('#suite-name').fill('Fixture Chrome');
      await click('save-suite');
      await textIncludes(page, '#notice', 'Suite saved');
      await click('clear-selection');
      await click('load-suite');
      await textIncludes(page, '#selection-count', '3 selected');
      assert(
        readFileSync(join(root, 'test-suites.json'), 'utf8').includes(
          '"name": "Fixture Chrome"',
        ),
      );
      await page.reload();
      await page.locator('#draft-banner').waitFor({ state: 'visible' });
      await click('restore-draft');
      await textIncludes(page, '#selection-count', '3 selected');
      await page.reload();
      await page.locator('#draft-banner').waitFor({ state: 'visible' });
      await click('discard-draft');
      await page
        .locator('#suite-select')
        .selectOption({ label: 'Fixture Chrome (3)' });
      await click('load-suite');
      await page.waitForFunction(
        () => !(document.getElementById('run') as HTMLButtonElement).disabled,
      );
      await click('run');
      await page.waitForFunction(
        () =>
          document.getElementById('execution')?.dataset.phase === 'finished',
      );
      await textIncludes(page, '#count-failed', '1');
      assert.equal(
        await page.locator('.result[open][data-status=FAILED]').count(),
        1,
      );
      await captureReview(page, 'finished');
      for (const filter of ['FAILED', 'PASSED', 'OTHER', 'ALL'])
        await page.locator(`[data-result-filter=${filter}]`).click();
      await page
        .locator('.result[data-status=PASSED] > summary')
        .first()
        .click();
      await page.locator('.technical > summary').first().click();
      let sourceOpened = false;
      await page.route('**/api/open-source', (route) => {
        sourceOpened = route
          .request()
          .postDataJSON()
          .file.startsWith('features/');
        return route.fulfill({
          contentType: 'application/json',
          body: '{"opened":true}',
        });
      });
      await page.locator('.code-link').first().click();
      await textIncludes(page, '#notice', 'Opened the code location');
      assert(sourceOpened);
      await page.unroute('**/api/open-source');
      await page.locator('.logs > summary').click();
      await page.locator('#log-search').fill('Fixture log: passes');
      await textIncludes(page, '#log-count', 'matching line');
      assert(
        !(await page.locator('#log').textContent())?.includes(
          'Local fixture failure',
        ),
      );
      await page.locator('#log-search').fill('no-such-result');
      await textIncludes(page, '#log', 'No log lines match');
      await page.locator('#log-search').fill('');
      const downloadEvent = page.waitForEvent('download');
      await click('export-results');
      const download = await downloadEvent;
      const summary = JSON.parse(
        readFileSync((await download.path())!, 'utf8'),
      );
      assert.equal(summary.cases.length, 3);
      assert(!('log' in summary) && !('token' in summary));
      const popupEvent = page.waitForEvent('popup');
      await click('report');
      const popup = await popupEvent;
      await popup.waitForLoadState();
      assert((await popup.textContent('h1'))?.includes('report fixture'));
      await popup.close();
      await click('prepare-failed');
      await textIncludes(page, '#selection-count', '1 selected');
      await textIncludes(page, '#plan-summary', '1 test will run');
      assert.equal(runner.state.phase, 'finished');
      await click('clear-results');
      assert.equal(await page.locator('.result').count(), 0);
      await click('show-last-run');
      assert.equal(await page.locator('.result').count(), 3);
      await click('clear-selection');
      await page.locator('#search').fill('DEMO-03');
      await click('select-visible');
      await page.waitForFunction(
        () => !(document.getElementById('run') as HTMLButtonElement).disabled,
      );
      await click('run');
      await textIncludes(page, '#run-status', 'Tests are running');
      await click('stop');
      await textIncludes(page, '#run-status', 'Run stopped');
      assert(!runner.state.report);
      await page
        .locator('#suite-select')
        .selectOption({ label: 'Fixture Chrome (3)' });
      await click('load-suite');
      page.once('dialog', (dialog) => dialog.accept());
      await click('delete-suite');
      await textIncludes(page, '#notice', 'Suite deleted');

      await page.locator('#search').fill('');
      await click('reset-filters');
      await click('select-visible');
      await textIncludes(page, '#selection-count', '5 selected');
      await page.locator('#chosen-scroll-hint').waitFor({ state: 'visible' });
      await page.locator('#chosen').focus();
      await page.keyboard.press('PageDown');
      await page.waitForFunction(
        () => document.getElementById('chosen')!.scrollTop > 0,
      );
      assert(
        await page.evaluate(() => {
          const list = document
            .querySelector('.selection-list-panel')!
            .getBoundingClientRect();
          const run = document
            .querySelector('.run-plan')!
            .getBoundingClientRect();
          const suite = document
            .querySelector('.suite-form')!
            .getBoundingClientRect();
          return run.top - list.bottom >= 12 && suite.top - run.bottom >= 12;
        }),
        'selection, run and suites have separate boxes',
      );
      await captureReview(page, 'many-selected');
      for (const target of ['catalog', 'selection', 'execution']) {
        await page.locator(`nav a[href="#${target}"]`).focus();
        await page.keyboard.press('Enter');
        assert.equal(new URL(page.url()).hash, `#${target}`);
        await page
          .locator(`nav a[href="#${target}"][aria-current="location"]`)
          .waitFor();
      }
      for (const key of ['Alt+1', 'Alt+2', 'Alt+3']) {
        await page.locator('h1').click();
        await page.keyboard.press(key);
        assert(
          (await page.evaluate(() => document.activeElement?.id))?.endsWith(
            '-heading',
          ),
        );
      }
      for (const [index, key] of ['¡', '™', '£'].entries()) {
        await page.locator('h1').click();
        await page.evaluate(
          ({ index, key }) => {
            document.body.dispatchEvent(
              new KeyboardEvent('keydown', {
                key,
                code: `Digit${index + 1}`,
                altKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
          },
          { index, key },
        );
        assert.equal(
          await page.evaluate(() => document.activeElement?.id),
          ['catalog-heading', 'selection-heading', 'execution-heading'][index],
        );
      }
      await page.keyboard.press('?');
      assert(await page.locator('#help-dialog').isVisible());
      assert(
        (await page.locator('.shortcuts').textContent())?.includes('Option'),
      );
      assert(
        (await page.locator('.shortcuts').textContent())?.includes(
          'Windows/Linux',
        ),
      );
      await page.keyboard.press('Shift+Tab');
      assert(
        await page.evaluate(() => !!document.activeElement?.closest('dialog')),
      );
      await page.keyboard.press('Escape');
      for (const theme of ['dark', 'light']) {
        await click('theme');
        assert.equal(
          await page.locator('html').getAttribute('data-theme'),
          theme,
        );
        for (const width of [
          320, 390, 520, 600, 768, 920, 1024, 1199, 1200, 1280, 1440, 1470,
          1920,
        ]) {
          await page.setViewportSize({ width, height: 900 });
          if (width === 600) {
            await page
              .locator('#feature-filter')
              .selectOption('features/other/other.feature');
            await textIncludes(page, '#catalog-count', '1 / 5');
            await page.locator('#feature-filter').selectOption('');
          }
          await click('expand-features');
          assert(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
            `overflow ${theme} ${width}`,
          );
          const overlaps = await page.evaluate(() => {
            const controls = [
              ...document.querySelectorAll(
                'button, select, input:not([type=checkbox])',
              ),
            ].filter((el) => el.getClientRects().length);
            const rectangles = controls.map((element) => {
              const r = element.getBoundingClientRect();
              const rect = {
                id: element.id,
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
              };
              for (
                let parent = element.parentElement;
                parent;
                parent = parent.parentElement
              ) {
                const style = getComputedStyle(parent);
                const clip = parent.getBoundingClientRect();
                if (style.overflowX !== 'visible') {
                  rect.left = Math.max(rect.left, clip.left);
                  rect.right = Math.min(rect.right, clip.right);
                }
                if (style.overflowY !== 'visible') {
                  rect.top = Math.max(rect.top, clip.top);
                  rect.bottom = Math.min(rect.bottom, clip.bottom);
                }
              }
              return rect;
            });
            return rectangles.flatMap((x, index) =>
              rectangles
                .slice(index + 1)
                .filter((y) => {
                  return (
                    Math.min(x.right, y.right) - Math.max(x.left, y.left) > 2 &&
                    Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 2
                  );
                })
                .map((y) => `${x.id}/${y.id}`),
            );
          });
          assert.deepEqual(overlaps, [], `controls overlap ${theme} ${width}`);
          const unboxedActions = await page
            .locator('button')
            .evaluateAll((buttons) =>
              buttons
                .filter((button) => button.getClientRects().length)
                .filter((button) => {
                  const style = getComputedStyle(button);
                  return (
                    parseFloat(style.borderTopWidth) < 1 ||
                    style.borderTopStyle === 'none' ||
                    ['transparent', 'rgba(0, 0, 0, 0)'].includes(
                      style.borderTopColor,
                    )
                  );
                })
                .map((button) => button.id || button.textContent?.trim()),
            );
          assert.deepEqual(
            unboxedActions,
            [],
            `action boundaries ${theme} ${width}`,
          );
          const overflowingLabels = await page
            .locator('button, #report')
            .evaluateAll((controls) =>
              controls
                .filter(
                  (control) =>
                    control.getClientRects().length &&
                    control.scrollWidth > control.clientWidth + 1,
                )
                .map((control) => control.id || control.textContent?.trim()),
            );
          assert.deepEqual(
            overflowingLabels,
            [],
            `control text overflow ${theme} ${width}`,
          );
          const dropdowns = await page
            .locator('.select-control')
            .evaluateAll((wrappers) =>
              wrappers
                .filter((wrapper) => wrapper.getClientRects().length)
                .map((wrapper) => {
                  const select = wrapper.querySelector('select')!;
                  const rect = select.getBoundingClientRect();
                  const arrow = getComputedStyle(wrapper, '::after');
                  const inset = parseFloat(arrow.insetInlineEnd);
                  const center =
                    rect.right - inset - parseFloat(arrow.width) / 2;
                  const hit = document.elementFromPoint(
                    center,
                    rect.top + rect.height / 2,
                  );
                  return {
                    id: select.id,
                    inset,
                    padding: parseFloat(
                      getComputedStyle(select).paddingInlineEnd,
                    ),
                    receivesClick:
                      rect.top < 0 ||
                      rect.bottom > innerHeight ||
                      hit === select,
                  };
                }),
            );
          for (const dropdown of dropdowns) {
            assert(
              dropdown.inset >= 12 && dropdown.padding >= 36,
              `dropdown spacing ${dropdown.id} ${width}`,
            );
            assert(
              dropdown.receivesClick,
              `chevron blocks click ${dropdown.id} ${width}`,
            );
          }
          await click('help');
          assert(
            await page.evaluate(() => {
              const r = document
                .querySelector('dialog[open]')!
                .getBoundingClientRect();
              return r.left >= 0 && r.right <= window.innerWidth;
            }),
          );
          await page.keyboard.press('Escape');
        }
      }
      await page.setViewportSize({ width: 720, height: 500 });
      await page.evaluate(
        () => (document.documentElement.style.fontSize = '200%'),
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        '200% text resize',
      );
      await page.evaluate(() => (document.documentElement.style.fontSize = ''));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(
        await page
          .locator('#run')
          .evaluate((el) => getComputedStyle(el).transitionDuration),
        '0s',
      );

      await page.route('**/api/state', (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: '{"error":"Fixture offline"}',
        }),
      );
      await textIncludes(page, '#connection', 'Connection lost');
      assert(await page.locator('#run').isDisabled());
      await page.unroute('**/api/state');
      await textIncludes(page, '#connection', 'connected');
      await page.route('**/api/catalog', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            cases: [],
            suites: [],
            root,
            token: 'fixture',
          }),
        }),
      );
      await page.reload();
      await textIncludes(page, '#features', 'no scenarios yet');
      await page.unroute('**/api/catalog');
      await page.route('**/api/catalog', (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: '{"error":"Catalog fixture unavailable"}',
        }),
      );
      await page.reload();
      await textIncludes(page, '#load-error', 'Could not read the catalog');
      await page.unroute('**/api/catalog');
      await click('reload');
      await textIncludes(page, '#catalog-count', '5 / 5');
      assert.deepEqual(
        errors.filter((error) => !error.includes('503')),
        [],
      );
      console.log(
        `Verified ${await browser.version()}: all controls, fixtures only; themes, 13 widths 320–1920, 200% text, offline and catalog recovery.`,
      );
    } catch (error) {
      console.log(
        'Browser state at failure:',
        await page.locator('#notice').textContent(),
        await page.locator('#run-status').textContent(),
      );
      await page.screenshot({
        path: join(tmpdir(), 'demoqa-ui-browser-failure.png'),
        fullPage: true,
      });
      throw error;
    } finally {
      if (runner.state.phase === 'running') runner.stop();
      await runner.done;
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  },
);
