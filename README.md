# Demoqa Automation Test

[![Tests](https://github.com/yedijaezra29/demoqa-automation/actions/workflows/test.yml/badge.svg)](https://github.com/yedijaezra29/demoqa-automation/actions/workflows/test.yml)

Automated tests for four pages of [demoqa.com](https://demoqa.com) and its Book Store API, written with Playwright, TypeScript, and Cucumber, using the Page Object Model with a core layer of `UIAction` and `UIAssert` for the browser and `APIAction` and `APIAssert` for the API.

A one-page overview of this project is live at [yedijaezra29.github.io/demoqa-automation](https://yedijaezra29.github.io/demoqa-automation/) (source in [docs/index.html](docs/index.html)): terminal output compared side by side, how to read a failed test, the HTML report, and test coverage.

## Contents

- [What is tested](#what-is-tested)
- [Getting started](#getting-started)
- [Commands](#commands)
  - [Running tests](#running-tests)
  - [Running a Test Suite](#running-a-test-suite)
  - [Runner UI](#runner-ui)
  - [Regression cycles](#regression-cycles)
  - [Managing the report](#managing-the-report)
  - [Checking the code](#checking-the-code)
  - [Overriding settings for one run](#overriding-settings-for-one-run)
- [Terminal output](#terminal-output)
  - [Example: finding where a test failed](#example-finding-where-a-test-failed)
- [HTML report](#html-report)
  - [How failures are grouped](#how-failures-are-grouped)
- [Why I built a custom terminal output and report](#why-i-built-a-custom-terminal-output-and-report)
  - [Terminal: default vs custom](#terminal-default-vs-custom)
  - [HTML report: default vs custom](#html-report-default-vs-custom)
- [Finding the cause of a failed test](#finding-the-cause-of-a-failed-test)
- [Architecture and folder structure](#architecture-and-folder-structure)
  - [Rules for writing tests](#rules-for-writing-tests)
  - [Methods in src/core/](#methods-in-srccore)
- [Settings](#settings)
- [VS Code (optional)](#vs-code-optional)

## What is tested

There are 40 scenarios, 28 on the web pages and 12 on the Book Store API: 17 positive (the feature works as intended) and 23 negative (the app rejects wrong input or actions).

| Page                      | Positive                                                                                      | Negative                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Web Tables                | Adds 5 users at once and checks each one in the table, searches for a user, deletes a user    | Search with no results, the Add form rejects an email without @, an empty First Name, letters in Age or Salary, an empty form |
| Droppable                 | Drag Me is accepted on the Simple tab, Acceptable is accepted on the Accept tab               | A box dropped outside the target, Not Acceptable rejected on the Accept tab                                                   |
| Resizable                 | Size 400 × 200, the 150 × 150 minimum, and the 500 × 300 maximum                              | Dragged past the maximum or below the minimum, the box stops at the limit                                                     |
| Student Registration Form | All fields filled, only required fields filled, a Mobile number over 10 digits cut down to 10 | Empty First Name or Last Name, Mobile under 10 digits or containing letters, email without @, no Gender selected, empty form  |
| Book Store API            | Lists the books, creates a user, gets a token, adds and removes books, deletes a user         | A weak password, creating the same user twice, a wrong password, no token, an unknown ISBN, the same book added twice         |

The API scenarios run without a browser. Each one creates its own user with a unique name and deletes it at the end, also when the scenario fails.

## Getting started

You need Node.js 20.12 or newer. Every command below is the same on macOS, Linux, and Windows (Command Prompt or PowerShell) and runs from a terminal. The runner UI and the VS Code extension are optional.

Install dependencies once:

```bash
npm install
npx playwright install chromium
```

Run every test:

```bash
npm test
```

When the run finishes, the HTML report opens in your browser. Each run gets its own folder, for example `reports/2026-12-24/test-report-all-features/`, so an earlier report is never overwritten.

To run one page only:

```bash
npm run test:webtables
npm run test:droppable
npm run test:resizable
npm run test:practice-form
```

To run only the API tests, use `npm run test:api`.

To watch the browser while tests run, use `npm run test:headed`.

## Commands

Run every command from the project root.

### Running tests

| Command                       | What it does                                        |
| ----------------------------- | --------------------------------------------------- |
| `npm test`                    | Run every test, then build and open the HTML report |
| `npm run test:webtables`      | Run Web Tables tests only                           |
| `npm run test:droppable`      | Run Droppable tests only                            |
| `npm run test:resizable`      | Run Resizable tests only                            |
| `npm run test:practice-form`  | Run Student Registration Form tests only            |
| `npm run test:api`            | Run Book Store API tests only, without a browser    |
| `npm test -- --tags @FORM-01` | Run tests by tag                                    |
| `npm run test:raw`            | Run every test without building a report (faster)   |
| `npm run test:headed`         | Run every test with the browser visible             |

Every scenario has a test code (`@WEBTABLES-01` to `@WEBTABLES-09`, `@DROPPABLE-01` to `04`, `@RESIZABLE-01` to `05`, `@FORM-01` to `10`, `@API-01` to `12`) and a `@positive` or `@negative` tag. A few examples:

```bash
npm test -- --tags @positive
npm test -- --tags @negative
npm test -- --tags "@webtables and @negative"
npm test -- --tags "@WEBTABLES-01 or @FORM-01"
```

### Running a Test Suite

| Command                              | What it does                                    |
| ------------------------------------ | ----------------------------------------------- |
| `npm run suite`                      | List the Test Suites                            |
| `npm run suite -- Regression`        | Run the Regression suite, then build the report |
| `npm run suite -- Smoke --no-report` | Run the Smoke suite without building a report   |

Available suites: Regression (every scenario), Smoke (one main scenario per page), Positive, and Negative. Scenarios run in the order listed in the suite.

The suites live in `test-suites.json`. Each entry names a scenario by its feature file, title, and test code, not by line number, so adding lines to a `.feature` file does not break a suite. If a scenario's title changes, the run skips that entry and prints which one. Suites can be created in the [runner UI](#runner-ui) or by editing the file: copy one suite, change its `name`, and edit its `entries`.

### Runner UI

```bash
npm run ui
```

Then open `http://127.0.0.1:4317`. The page is a local test runner for people who would rather click than type tags. The ID button in the header switches it to Indonesian.

**Pick and order tests.** Search by test code, title, or tag, and filter by feature. The run follows the order you set with Up and Down. Save the selection as a suite and it is written to `test-suites.json`, so `npm run suite` runs the same list.

**Review before running.** Review run opens a dialog with the run plan, the test data those tests read, and the settings (browser, visible or hidden window, timeout, screenshots, video). A value changed here applies to that run only and never touches the JSON files. Save a set of changes as a profile to use it again. Profiles stay on your machine in `.vscode/demoqa-ui-profiles.json`, which git ignores.

<img src="docs/images/runner-review.png" alt="Review run dialog on the Test data tab, with the settings for the run beside it" width="100%">

**Follow the run.** Each test shows its steps, screenshots, and an estimate of the time left based on earlier runs. A failed test shows the same plain-language reason as the terminal, and its Scenario and Code links open the file at that line in VS Code.

**Sort out the failures.** Failed tests with the same cause become one entry. You can rerun just those tests, move the cause to another group, or set its severity and priority. Summary for chat gives you a short text to paste to the team.

<img src="docs/images/runner-results.png" alt="Run results in the runner UI, with failed tests grouped by cause" width="100%">

**Clean up.** Clean up reports lists the report folders with their size and deletes the ones you select.

The server listens on 127.0.0.1 only and rejects requests from other origins. Use `UI_PORT` to pick another port. Only one run happens at a time, across the UI, `npm run suite`, and `npm run ui:run`. Stop run waits for the browser to close and skips the report. If you edit the runner's own code while it is open, the page asks you to restart it.

The same runner works without the page:

| Command                                                            | What it does                                   |
| ------------------------------------------------------------------ | ---------------------------------------------- |
| `npm run ui:plan -- --tag @droppable`                              | Print the run order without running anything   |
| `npm run ui:run -- --tag @droppable`                               | Run every scenario with that tag               |
| `npm run ui:run -- --feature features/resizable/resizable.feature` | Run one feature file                           |
| `npm run ui:run -- --suite Smoke`                                  | Run a suite (same as `npm run suite -- Smoke`) |

### Regression cycles

A cycle collects several runs into one result, for example every run for one release. The latest result of each test counts, so you can see which tests have not run yet and which still fail. Open and close a cycle in the runner UI or from the terminal:

```bash
CYCLE="Release 1" npm run cycle:open
npm test
CYCLE="Release 1" npm run cycle:close
```

Results are kept in `history/`, which git ignores. The runner UI and the report read them to show the trend, tests whose result changes between runs, and whether a failure is new.

### Managing the report

| Command                                       | What it does                                                        |
| --------------------------------------------- | ------------------------------------------------------------------- |
| `npm run report`                              | Rebuild the report from the last test run                           |
| `npm run report:open`                         | Open the last report in the browser                                 |
| `npm run report:summary`                      | Save a short PDF summary next to the last report                    |
| `npm run report:summary -- --appendix`        | The same PDF, plus the details of every failed test                 |
| `npm run report:zip`                          | Zip the last report with its screenshots, ready to send             |
| `npm run report:prune`                        | List report folders older than 30 days without deleting them        |
| `npm run report:prune -- --keep-days 7 --yes` | Delete report folders older than 7 days                             |
| `npm run report:clean`                        | Delete everything in `reports/`. The results in `history/` are kept |

Add `-- --id` to `report:summary` or `report:zip` for Indonesian. On macOS, report folders older than 30 days move to the Trash after a run. Set `AUTO_PRUNE=0` to turn that off.

### Checking the code

| Command                   | What it does                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run check`           | TypeScript, format, architecture rules, line numbers in the docs, and unit tests                                   |
| `npm run typecheck`       | TypeScript type check only                                                                                         |
| `npm run format`          | Format every file                                                                                                  |
| `npm run format:check`    | Check formatting without changing files                                                                            |
| `npm run lint:arch`       | Check the [rules for writing tests](#rules-for-writing-tests): no fixed waits, no selectors outside locators files |
| `npm run lint:docs`       | Check that the line numbers and code snippets in this README and the overview page match the source                |
| `npm run docs:sync`       | Update those line numbers and snippets after a code change                                                         |
| `npm run test:unit`       | Unit tests for the report, history, runner, and VS Code extension                                                  |
| `npm run test:ui:browser` | Click through the runner UI in headless Chrome, both themes, 13 widths from 320 to 1920 px                         |

### Overriding settings for one run

Any setting from `.env` can be overridden for a single run. On macOS and Linux, put it in front of the command:

```bash
HEADLESS=false npm run test:droppable
BROWSER=firefox npm test
PROGRESS=detail npm test
```

In Windows PowerShell:

```powershell
$env:HEADLESS="false"; npm run test:droppable
```

In Windows Command Prompt:

```bat
set HEADLESS=false&& npm run test:droppable
```

In PowerShell and Command Prompt the value stays set until you close that terminal window. The one method that works the same everywhere is editing `.env` (a copy of `.env.example`).

`PROGRESS=detail` prints every step of every test case in the terminal, including passed steps and steps that did not run.

## Terminal output

I (yedijaezra) built the terminal output for this project myself, and I have used it on several projects at work. It replaces Cucumber's default output. Each test case takes one line: `▶ [2/28] FORM-02 ...` while it runs, then the result with its status written out, for example `✔ PASSED [2/28] FORM-02  Required fields alone are enough to submit  3.1s`. PASSED is green, FAILED red, and SKIPPED yellow, and the word is there so the status still reads without color.

For a failed test case, the terminal shows only the step that failed, the reason in plain words, the expected value next to what the page shows, and three locations you can open directly (cmd+click or ctrl+click in the VS Code terminal). Steps after the failure are counted in one line, for example `○ 2 later steps not run`. The locations:

- **Scenario**: the line in the `.feature` file
- **Code**: the line of code that failed, usually in the page object
- **Step**: the step definition that ran it

### Example: finding where a test failed

To see how it works, make one test fail on purpose:

1. Open `test-data/practice-form.json`. In the `confirmation` section, change `"Gender": "Male"` to `"Gender": "Female"`.
2. Run:

   ```bash
   npm run test:raw -- --tags @FORM-01
   ```

3. The terminal shows:

   ```
   ✘ FAILED [1/1] FORM-01  Fill in every field and submit  9.4s
     ✘ Then the confirmation popup shows all the student data  5.2s
         Text does not match
         Expected:   "Female"
         Actual:     "Male"
         Element:    Gender value in the confirmation popup
         Scenario:   features/practice-form/practice-form.feature:11
         Code:       features/practice-form/practice-form.page.ts:98
         Step:       features/practice-form/practice-form.steps.ts:75

   ────────────────────────────────────────────────────────────
   Done: 1 scenario in 0 min 9 s. 1 FAILED

   Check these:
     ✘ FORM-01  Fill in every field and submit
         features/practice-form/practice-form.feature:8
   ```

4. How to read it:
   - The step `✘ Then the confirmation popup shows all the student data` is the one that failed. The steps before it passed, so they are not printed. Use `PROGRESS=detail` to see them.
   - Below it is the reason: `Text does not match`. The test expected Gender "Female", but the popup says "Male". `Element` names the part of the page that was checked, the Gender value in the popup. The name comes from the last argument of the `UIAssert` call in the page object.
   - Hold cmd (macOS) or ctrl (Windows and Linux) and click a location to open the file at that exact line:
     - `Scenario` opens the failed step in the `.feature` file.
     - `Code` opens the check that failed in the page object. Lines inside `src/core/` are skipped, so it always lands in the page object.
     - `Step` opens the step definition that called that check.
   - In this example the app is right and the expected data is wrong, so the fix goes in `test-data/practice-form.json`.

5. Change `"Gender": "Female"` back to `"Gender": "Male"`.

Clickable locations work in the VS Code terminal. Other terminals vary, so if a location is not clickable, open the file and go to that line by hand.

Every run ends with a summary and a list of test cases to check. To see every step while tests run, use `PROGRESS=detail`.

## HTML report

I also built the HTML report myself, and use it on several projects at work. It replaces Cucumber's default report. `npm test` writes it to its own folder under `reports/` and opens it in the browser. It needs no server. The screenshots are separate files in that folder, so use `npm run report:zip` to send it to someone.

The top of the page shows the pass rate, the number of failed tests, and the causes with the most failures. Below it are four tabs:

- **Regression overview**: results per feature across the open cycle, the trend, and tests whose result changed between runs.
- **Triage**: failed tests grouped by cause, with the reason and a screenshot.
- **All tests**: every test with its steps, durations, logs, and screenshots. API steps also list each request and response. Searchable by code, title, or tag, and filterable by status and feature.
- **Environment**: the tested URL, browser, viewport, timeout, tags, and the Node.js, Cucumber, and Playwright versions.

**Export summary PDF** saves a short summary for people who do not need the step details. The ID button switches the report to Indonesian. To rebuild the report from the last run without running the tests again, use `npm run report`.

### How failures are grouped

| Group             | When a failure lands here                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| Possible defect   | The page or API response shows something other than the expected value. Check it by hand before reporting. |
| Unverified        | An element was not found or a wait timed out. Often a selector or flow problem.                            |
| Known defect      | The test is listed in `tools/report/known-defects.json`.                                                   |
| Environment issue | Network failure, server error, or a closed browser.                                                        |

A possible defect also gets a severity (Critical, High, Medium, Low) and a priority (P0 to P2). Moving a cause to another group in the runner UI saves a rule to `tools/report/triage-rules.json`, so the next run groups it the same way.

To mark a defect as known, add the test code to `tools/report/known-defects.json`. `match` is optional: with it, only failures whose message contains that text count as known.

```json
{
  "FORM-01": {
    "defect": "DEMO-1",
    "note": "The popup shows the wrong Gender",
    "match": "Gender value"
  }
}
```

If that test passes later, the report marks it for a retest so the entry can be removed.

## Why I built a custom terminal output and report

Cucumber's default output and report are hard to read, especially when a test fails, so I built my own. All images below use the same example: five Student Registration Form test cases, with FORM-01 failing on purpose (the expected Gender in the test data changed to "Female").

### Terminal: default vs custom

<table>
  <tr>
    <th width="50%">Cucumber default</th>
    <th width="50%">Custom</th>
  </tr>
  <tr>
    <td><img src="docs/images/terminal-default.png" alt="Default Cucumber terminal output when FORM-01 fails" width="100%"></td>
    <td><img src="docs/images/terminal-custom.png" alt="Custom terminal output when FORM-01 fails" width="100%"></td>
  </tr>
  <tr>
    <td valign="top">
      <ul>
        <li>While tests run you only see dots, with no test case names.</li>
        <li>The failure reason is the raw <code>UIAssert</code> line with its retry counters, followed by a stack trace that starts inside the core layer instead of at the check that failed.</li>
      </ul>
    </td>
    <td valign="top">
      <ul>
        <li>One line per test case, with PASSED or FAILED written out, its test code, and duration.</li>
        <li>A failed test case shows the failed step, a short reason, and the expected value next to the actual one.</li>
        <li>Three clickable locations, then a summary and a list of tests to check.</li>
      </ul>
    </td>
  </tr>
</table>

### HTML report: default vs custom

<table>
  <tr>
    <th width="50%">Cucumber default</th>
    <th width="50%">Custom</th>
  </tr>
  <tr>
    <td><img src="docs/images/report-default.png" alt="Default Cucumber HTML report" width="100%"></td>
    <td><img src="docs/images/report-custom-overview.png" alt="Custom HTML report, with the pass rate and the failure cause at the top" width="100%"></td>
  </tr>
  <tr>
    <td valign="top">
      <ul>
        <li>A list of scenarios and steps with their status, plus a passed or failed filter.</li>
        <li>The technical error is printed as-is under the failed step.</li>
        <li>The header shows the laptop's operating system.</li>
      </ul>
    </td>
    <td valign="top">
      <ul>
        <li>The first screen shows the pass rate, the count per status, and the main causes.</li>
        <li>Failed tests are grouped by cause, and a summary can be exported to PDF.</li>
        <li>A PM or client can read it without opening the code.</li>
      </ul>
    </td>
  </tr>
</table>

Opening a test shows why it failed, the screen at that moment, and every step.

<img src="docs/images/report-custom-detail.png" alt="FORM-01 in the custom report: expected and actual value, screenshot, and steps" width="100%">

## Finding the cause of a failed test

I wrote the failure messages so that anyone who uses or maintains this suite, not only me, knows which file to open. Every failure points to three locations, one per layer of the code:

| Location   | File                                                             | What it holds                    |
| ---------- | ---------------------------------------------------------------- | -------------------------------- |
| `Scenario` | `features/<feature>/<feature>.feature`                           | Test steps in plain language     |
| `Step`     | `features/<feature>/<feature>.steps.ts`                          | The link between steps and pages |
| `Code`     | `features/<feature>/<feature>.page.ts`, or `.api.ts` for the API | Page or API actions and checks   |

The reason on the first line usually tells you where to look:

| Failure reason                                          | What to check                                                                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Text does not match`                                   | The expected value in `test-data/<feature>.json`. If the data is right, the app probably changed or has a bug.       |
| `Element count does not match`                          | Test data or app behavior, such as the number of rows in a table.                                                    |
| `Element is not visible, element not found on the page` | The selector in `features/<feature>/<feature>.locators.ts`. Usually the page layout changed.                         |
| `Element did not appear after ... seconds`              | The selector, or a slow page.                                                                                        |
| `Could not click within ... seconds`                    | The selector, or an element covered by something else, such as a popup.                                              |
| `This step has no step definition`                      | A new step in the `.feature` file with no match in the steps file.                                                   |
| `Response status does not match`                        | The `Response` line, which has the reason the API gave. Then the expected values in `test-data/book-store-api.json`. |
| `Page could not be opened (...)`                        | The internet connection, or demoqa itself being down.                                                                |

The full stack trace is still in the HTML report (open the test under All tests), with paths relative to the project folder, so it matches the files in the repo.

## Architecture and folder structure

Each layer only calls the layer below it:

```text
Feature (.feature)
  └── Step Definition (.steps.ts)    thin translation from a sentence to a page method
        └── Page Object (.page.ts)    actions and checks for one page
              └── Locator (.locators.ts)    every selector for that page
                    └── Core (src/core/)    UIAction for actions, UIAssert for checks
                          └── Playwright → Browser
```

The API tests use the same layers without a browser. An API object (`.api.ts`) takes the place of the page object and locators, and calls `APIAction` and `APIAssert`.

```text
features/
  web-tables/
    web-tables.feature      scenarios in plain language
    web-tables.steps.ts     step definitions, connecting scenarios to the page
    web-tables.page.ts      page actions and result checks (verify)
    web-tables.locators.ts  element selectors
  droppable/                same layout
  resizable/                same layout
  practice-form/            same layout
  book-store-api/
    book-store-api.feature  API scenarios in plain language
    book-store-api.steps.ts step definitions
    book-store-api.api.ts   API requests, response checks, and user cleanup
components/                 UI modules shared by more than one page
src/
  core/
    UIAction.ts             every browser action: click, fill, select, upload, drag, wait
    UIAssert.ts             every check, retried until it passes or times out
    APIAction.ts            every API request: get, post, put, delete
    APIAssert.ts            every check on an API response
    api-calls.ts            keeps each request and response for the report
    mask-secrets.ts         hides passwords and tokens in failure messages and the report
    text-warnings.ts        records small text differences found by looseText
  config/
    env.ts                  settings from .env
    validation.ts           demoqa's validation red
  utils/
    browser.ts              BrowserManager: opens and closes a browser per UI scenario
    api-client.ts           opens the API client for one scenario
    keep-awake.ts           keeps the Mac awake while tests run
support/
  hooks.ts                  Before/After per scenario: browser, screenshots, video, API users
  world.ts                  TestWorld: the page or API client and state of one scenario
test-data/                  test data per page or API as JSON, plus a photo for upload
reports/                    one report folder per run, by date (ignored by git)
history/                    results of past runs and cycles (ignored by git)
tools/
  report/                   terminal output, HTML report, history, triage, PDF and ZIP
  ui/                       runner UI and the ui, suite, and cycle commands
  lint/                     architecture rules and doc line numbers checks
  vscode/                   installs the VS Code tasks and extension
  vscode-extension/         the Testing panel extension
docs/                       project overview page and README images
test-suites.json            Test Suite list
```

All files for one page live in one folder. Its test data lives in `test-data/` under the same name, for example `test-data/web-tables.json`.

Feature files only hold steps in plain language. Input values and expected results are in JSON, and the checks are the `verify...` methods in the page object. To add or change data, edit the JSON file.

### Rules for writing tests

`npm run lint:arch` checks the first three rules and the ban on fixed waits. It also runs in `npm run check`.

- Step definitions only call page object methods. No selectors, checks, or browser handling in step files.
- Every selector lives in the `.locators.ts` file of its page.
- Every browser action goes through `UIAction` and every check through `UIAssert`. Page objects never call Playwright or `expect` directly.
- API requests follow the same split: `APIAction` sends them and `APIAssert` checks the response.
- `UIAction`, `UIAssert`, `APIAction`, and `APIAssert` methods are `static async`, so every call needs `await`. Without it, the step finishes before the action runs and the error shows up in a different step.
- Waiting is always based on a condition (an element appears, disappears, or its text changes). No `waitForTimeout` or fixed sleeps.
- Page navigation lives in the page object, the browser opens and closes in `BrowserManager`, and the scenario lifecycle lives in `support/hooks.ts`.
- Selector priority: `data-testid`, role and visible name, a stable `id`, a stable attribute combination, then XPath only when nothing else works.
- Tests follow what the demoqa pages actually do. Selectors, text, and URLs are never invented.
- Fix problems in the narrowest layer responsible: a wrong selector in the locators file, wrong data in `test-data/`.

### Methods in `src/core/`

`UIAction`:

| Group         | Methods                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| Navigation    | `goto`                                                                  |
| Mouse         | `click`, `doubleClick`, `hover`, `dragTo`, `dragBy`                     |
| Text          | `inputText`, `clearText`, `fill`, `clear`, `type`, `press`              |
| Form          | `check`, `uncheck`, `selectOption`, `uploadFile`                        |
| Focus, scroll | `focus`, `blur`, `scrollIntoView`                                       |
| Wait          | `waitForAttached`, `waitForVisible`, `waitForHidden`, `waitForDetached` |

`UIAssert` retries a check every 100 ms until it passes or 5 seconds run out. If it still fails, the message says what should have held and what the last attempt saw, and the terminal turns that into a plain-language reason.

| Group        | Methods                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| Visibility   | `visible`, `hidden`                                                                                                |
| DOM presence | `attached`, `detached`, `count`                                                                                    |
| Content      | `text`, `looseText`, `texts`, `containsText`, `notContainsText`, `value`, `attribute`, `className`, `notClassName` |
| Appearance   | `css`, `size`                                                                                                      |
| State        | `enabled`, `disabled`, `checked`, `unchecked`                                                                      |
| Navigation   | `urlContains`                                                                                                      |

`looseText` accepts a difference in case, spacing, or punctuation. The test passes and the report shows a text warning with both versions.

`APIAction` has `get`, `post`, `put`, and `delete`. Each takes a Playwright `APIRequestContext` and returns the status code and body. An error status such as 401 is a normal response that a test can check. Only a request that gets no response at all fails by itself.

`APIAssert` checks a response once, because a response does not change after it arrives:

| Method        | What it checks                                                               |
| ------------- | ---------------------------------------------------------------------------- |
| `status`      | The status code                                                              |
| `field`       | One field, by name. `books.isbn` collects the `isbn` of every book           |
| `fieldFilled` | A field has a value, for values that change on every request such as a token |
| `body`        | The whole response                                                           |
| `emptyBody`   | The response has no content                                                  |

A failed API check shows the reason, the expected and actual value, the endpoint, the status code, and the response. The report also keeps every request and response under the step that sent it, for passed tests too. Passwords and tokens are shown as `***` in both.

### Where the Book Store API differs from its documentation

The API tests follow what the API does, checked with real requests. It differs from its [Swagger page](https://demoqa.com/swagger/) in a few places:

- Creating a user returns `userID`. Swagger and the other endpoints call it `userId`.
- A weak password returns 400, which Swagger does not list.
- A wrong password still returns 200. Only the body says it failed, so the test checks `status`, `result`, and `token` as well.
- Deleting a user returns 204, which Swagger describes as "Unauthorized".
- `User exists!` only appears when both the user name and the password match. The same name with another password creates a second user.

## Settings

Settings are read from a `.env` file. Every setting has a default, so tests run without that file. To change one, copy `.env.example` to `.env` and edit the value:

| Setting               | Default              | What it does                                                                                         |
| --------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `BASE_URL`            | `https://demoqa.com` | The site under test                                                                                  |
| `BROWSER`             | `chromium`           | Also accepts `firefox` or `webkit` (install them first with `npx playwright install firefox webkit`) |
| `HEADLESS`            | `true`               | `false` to show the browser                                                                          |
| `DEFAULT_TIMEOUT`     | `15000`              | How long to wait for an element, in milliseconds                                                     |
| `STEP_SCREENSHOT`     | `expected`           | `expected`: a screenshot at every check, `true`: every step, `false`: only on failure                |
| `REPORT_OPEN`         | `true`               | `false` to stop the report from opening automatically                                                |
| `IGNORE_HTTPS_ERRORS` | `false`              | `true` for sites with an invalid HTTPS certificate                                                   |
| `RECORD_VIDEO`        | `false`              | `true` to record a video of every scenario to `reports/videos/`                                      |

Two more variables only make sense for one run, so they are not in `.env.example`: `CYCLE` adds the run to the open [cycle](#regression-cycles) with that name, and `AUTO_PRUNE=0` keeps old report folders.

## VS Code (optional)

Everything above runs from a terminal. For VS Code users, one command installs a Testing panel extension and a set of tasks:

```bash
npm run vscode:setup
```

Quit VS Code completely and open it again so it loads the extension. The command builds the extension from `tools/vscode-extension/`, copies it into `~/.vscode/extensions`, and adds tasks to `.vscode/tasks.json` without removing tasks you already have (the old file is kept as `tasks.json.backup`).

The Testing panel lists every feature, scenario, and step. Press Run on a scenario or feature and the test runs in a terminal named Demoqa Test. Results come from `reports/messages.ndjson` while the run is going, so runs started from any terminal (`npm test`, `npm run suite`, the runner UI) also update the panel. The full guide is in [tools/vscode-extension/README.md](tools/vscode-extension/README.md).

Terminal → Run Task lists the tasks:

| Task                                 | What it does                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| Demoqa: Open runner UI               | Start the runner UI                                                              |
| Demoqa: Run feature / tag / suite    | Run a feature, a tag, or a suite through the runner                              |
| Demoqa: Run tests with error markers | Run a tag expression and mark each failure in the Problems panel and in the file |
| Demoqa: Show errors from last run    | Mark the failures from the last run, whichever command started it                |
| Demoqa: Clear error markers          | Clear those markers                                                              |

The error markers point at the failed step in the `.feature` file, the step definition, and the page object line, with the same plain-language reason as the terminal.
