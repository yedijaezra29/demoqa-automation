# Demoqa Tests (VS Code extension)

Shows this repo's Cucumber scenarios in the VS Code **Testing** panel (the flask icon in the Activity Bar).

## Install

From the repo root:

```bash
npm run vscode:setup
```

The command bundles `src/extension.ts` with esbuild, copies it to `~/.vscode/extensions/yedijaezra.demoqa-tests-<version>`, replaces any older version of this extension, and registers it in VS Code's `extensions.json`. If that file is not valid JSON, the command stops without touching it. Quit VS Code completely and open it again so the new version loads. Open the repo folder as the workspace root; the extension activates when `cucumber.mjs` is in the root.

## What it shows

- A tree of Feature → Scenario (TC tag and title) → Step, read from the `.feature` files with the Gherkin parser Cucumber uses. A Scenario Outline shows one item per Examples row. The tree reloads when a `.feature` file changes.
- Each scenario turns ✔ passed, ✘ failed, or ○ skipped while the run is going. Each step shows `✓ Passed`, `✕ Failed`, or `○ Skipped`.
- A failed scenario shows the reason in plain words, the same text as the terminal, for example `Text does not match` with `Expected` and `Actual` below it. The message points at the failed step's line, and the Call Stack lists the frames from the error so a click opens the file at that line.

## Running tests

- The Run button on a scenario runs `npm run test:raw -- --tags '@FORM-01'` in a terminal named Demoqa Test. Running a feature uses the feature tag, for example `@webtables`. A scenario without a TC tag runs by title with `--name`.
- Run All at the top of the panel asks first: **By tag…** (for example `@WEBTABLES-01 or @FORM-01`), one feature, or **All scenarios**.
- Stop in the Testing panel sends Ctrl+C to the Demoqa Test terminal.
- If a run is still going, Run shows a warning instead of starting a second run, because two runs at once write to the same `reports/messages.ndjson`.

## Runs from other places

The extension follows `reports/messages.ndjson` as it grows, so a run started from any terminal, the runner UI, or `npm run suite` also updates the panel as "Run from terminal". It reads the file in chunks and skips large screenshot attachments, so a long run does not slow VS Code down. If a run never writes its final message (for example the process was killed), the extension checks with `lsof` whether any process still has the file open and closes the run when none does.

## Security

- The extension only activates in trusted folders (Workspace Trust), because Run executes npm commands.
- Tags, scenario titles, and paths are wrapped in single quotes, and the tag input rejects shell characters such as `$`, `;`, and backticks.
- The bundle makes no network calls; a unit test checks that it does not load `http`, `https`, `net`, or `tls`.

## Tests

`src/testing.test.ts` runs with `npm run test:unit`. It checks the tree against every `.feature` file in the repo, the quoting of every command, reading `messages.ndjson` byte by byte, the installer, and the run lifecycle with a stubbed VS Code API.
