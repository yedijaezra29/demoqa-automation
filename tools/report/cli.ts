import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { cleanReports, reportsInUse } from './clean.ts';
import { readEnvelopes } from './messages.ts';
import {
  MESSAGES_FILE,
  REPORTS_DIR,
  RUN_INFO_FILE,
  SHOTS_DIR,
} from './paths.ts';
import { buildPayload, type ReportPayload } from './payload.ts';
import { keepDays, PREVIEW_KEEP_DAYS, pruneReports } from './prune.ts';
import type { RunInfo } from './run-info.ts';
import { generateSummaryPdf } from './summary-pdf.ts';
import { latestReport, writeReport } from './writer.ts';
import { zipReport } from './zip.ts';

const USAGE = `Usage: cli.ts <command>
  run <npm-script> [cucumber arguments]
  generate
  open
  summary [--appendix] [--id]
  zip [--id]
  prune [--keep-days N] [--yes]
  clean`;

async function generateReport(payload = loadPayload()): Promise<string> {
  const report = await writeReport(payload);
  if (report.missing)
    console.warn(
      `${report.missing} screenshot file${report.missing === 1 ? ' was' : 's were'} no longer in ${SHOTS_DIR}/ and will be missing from the report.`,
    );
  return report.html;
}

function loadPayload(): ReportPayload {
  if (!existsSync(MESSAGES_FILE)) {
    throw new Error(
      `${MESSAGES_FILE} not found. Run the tests first, for example npm test.`,
    );
  }

  return buildPayload(
    readEnvelopes(MESSAGES_FILE),
    readJson<Partial<RunInfo>>(RUN_INFO_FILE) ?? {},
    readJson<{ version: string }>('node_modules/playwright/package.json')
      ?.version ?? '',
  );
}

function latestHtml(): string {
  const report = latestReport();
  if (!report)
    throw new Error(
      'No HTML report found. Run npm test, or npm run report after a run.',
    );
  return report.html;
}

function openReport(file = latestHtml()): void {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [file]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', file]]
        : ['xdg-open', [file]];

  spawn(command, args, { detached: true, stdio: 'ignore' })
    .on('error', () => console.log(`Open the report manually: ${file}`))
    .unref();
}

async function runAndReport(script: string, args: string[]): Promise<number> {
  rmSync(MESSAGES_FILE, { force: true });
  rmSync(RUN_INFO_FILE, { force: true });

  const windows = process.platform === 'win32';
  const forwarded = windows
    ? args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg))
    : args;
  const result = spawnSync(
    windows ? 'npm.cmd' : 'npm',
    ['run', script, ...(forwarded.length ? ['--', ...forwarded] : [])],
    { stdio: 'inherit', shell: windows },
  );

  const file = await generateReport();
  console.log(`\nReport: ${file}`);

  if (shouldOpen()) {
    openReport(file);
  }
  return result.status ?? 1;
}

function shouldOpen(): boolean {
  return (
    !process.env.CI &&
    (process.env.REPORT_OPEN ?? 'true').toLowerCase() !== 'false'
  );
}

function clean(): number {
  if (reportsInUse(REPORTS_DIR)) {
    console.error(
      `A test run is still writing to ${REPORTS_DIR}/. Wait for it to finish.`,
    );
    return 1;
  }
  const files = cleanReports(REPORTS_DIR, true);
  console.log(
    files.length
      ? `Deleted from ${REPORTS_DIR}/: ${files.join(', ')}`
      : `${REPORTS_DIR}/ is already empty.`,
  );
  return 0;
}

function prune(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: { 'keep-days': { type: 'string' }, yes: { type: 'boolean' } },
  });
  if (values.yes && values['keep-days'] === undefined)
    throw new Error('Set --keep-days when you use --yes.');
  const days = keepDays(values['keep-days'] ?? PREVIEW_KEEP_DAYS);
  const result = pruneReports(process.cwd(), days, { apply: values.yes });
  for (const { path, bytes } of result.folders)
    console.log(`${(bytes / 1048576).toFixed(1)} MB  ${path}`);
  console.log(
    `${result.applied ? 'Deleted' : 'Preview only, nothing deleted'}: ${result.folders.length} folder${result.folders.length === 1 ? '' : 's'} older than ${days} days.`,
  );
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  const language = args.includes('--id') ? 'id' : 'en';

  switch (command) {
    case 'run': {
      const [script, ...rest] = args;
      if (!script) {
        console.error(USAGE);
        return 1;
      }
      return runAndReport(script, rest);
    }
    case 'generate':
      console.log(`Report: ${await generateReport()}`);
      return 0;
    case 'open':
      openReport();
      return 0;
    case 'summary': {
      const { file, pages } = await generateSummaryPdf(latestHtml(), {
        appendix: args.includes('--appendix'),
        language,
      });
      console.log(
        `Summary PDF (${pages} page${pages === 1 ? '' : 's'}): ${file}`,
      );
      return 0;
    }
    case 'zip':
      console.log(`Report ZIP: ${await zipReport(latestHtml(), language)}`);
      return 0;
    case 'prune':
      prune(args);
      return 0;
    case 'clean':
      return clean();
    default:
      console.error(USAGE);
      return 1;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
