import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

import {
  chooseReportDir,
  featureFolders,
  readMarker,
  REPORT_MARKER,
  reportName,
} from './folder.ts';
import {
  LATEST_REPORT_NAME,
  MESSAGES_FILE,
  REPORTS_DIR,
  RUN_INFO_FILE,
  RUNNER_STYLE_FILE,
  TEMPLATE_FILE,
} from './paths.ts';
import { historyCase, type ReportCase, type ReportPayload } from './payload.ts';
import { reportOverview } from './history.ts';
import { compactCodes, testCaseCode } from './test-case.ts';
import { readTriageRules } from './triage.ts';
import { prerender } from './prerender.ts';

export const DATA_FILE = 'data.js';

const FILE_TYPES: Record<string, string> = {
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const scriptJson = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

export interface WrittenReport {
  dir: string;
  html: string;
  base: string;
  missing: number;
}

export interface WriteOptions {
  reportsDir?: string;
  root?: string;
  messagesFile?: string;
  runInfoFile?: string;
  prerender?: boolean;
}

export function runnerTokens(file = RUNNER_STYLE_FILE): string {
  const css = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const light = /^:root \{[\s\S]*?^\}/m.exec(css)?.[0] ?? '';
  const dark =
    /^:root\[data-theme='dark'\] \{[\s\S]*?^\}/m.exec(css)?.[0] ?? '';
  return `${light}\n${dark}`;
}

export function reportHtml(title: string, inlineScript?: string): string {
  return readFileSync(TEMPLATE_FILE, 'utf8')
    .replace('<script src="data.js"></script>', (tag) =>
      inlineScript === undefined ? tag : `<script>${inlineScript}</script>`,
    )
    .replace(
      '/*__RUNNER_TOKENS__*/',
      () =>
        `${runnerTokens()}\n${readFileSync(new URL('../ui/public/overview.css', import.meta.url), 'utf8')}`,
    )
    .replace(
      '<script id="overview-script"></script>',
      () =>
        `<script id="overview-script">${readFileSync(new URL('../ui/public/overview.js', import.meta.url), 'utf8')}</script>`,
    )
    .replace('/*__SHARED_CONTROLS__*/', () =>
      readFileSync(
        new URL('../ui/public/controls.css', import.meta.url),
        'utf8',
      ),
    )
    .replace('__REPORT_TITLE__', () => escapeHtml(title));
}

export async function writeReport(
  payload: ReportPayload,
  options: WriteOptions = {},
): Promise<WrittenReport> {
  const reportsDir = options.reportsDir ?? REPORTS_DIR;
  const name = reportName(
    payload.testCases.map((item) => item.location),
    featureFolders(options.root ?? '.'),
  );
  const { dir, base } = chooseReportDir(
    reportsDir,
    payload.run.startTime,
    name,
  );
  rmSync(join(dir, 'shots'), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  let missing = 0;
  for (const [file, source] of Object.entries(payload.sources ?? {})) {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    if ('base64' in source)
      writeFileSync(target, Buffer.from(source.base64, 'base64'));
    else if (existsSync(source.copy)) {
      try {
        linkSync(source.copy, target);
      } catch {
        copyFileSync(source.copy, target);
      }
    } else missing++;
  }

  const { sources, ...data } = payload;
  data.overview ??= reportOverview(
    options.root ?? '.',
    data.run.startTime,
    data.testCases.map(historyCase),
    readTriageRules(),
  );
  const report = { ...data, printIndex: printIndex(data.testCases) };
  writeFileSync(
    join(dir, DATA_FILE),
    `window.RUN_REPORT = ${JSON.stringify(report)};\n`,
  );
  const html = join(dir, `${base}.html`);
  writeFileSync(
    html,
    reportHtml(
      `${payload.title} · ${base}`,
      inlineScript(report, embeddedFiles(dir, Object.keys(sources ?? {}))),
    ),
  );
  for (const file of [
    options.messagesFile ?? MESSAGES_FILE,
    options.runInfoFile ?? RUN_INFO_FILE,
  ])
    if (existsSync(file)) copyFileSync(file, join(dir, basename(file)));
  writeFileSync(
    join(dir, REPORT_MARKER),
    JSON.stringify({ runStart: payload.run.startTime, html: `${base}.html` }),
  );
  writeFileSync(
    join(reportsDir, LATEST_REPORT_NAME),
    JSON.stringify({ dir: relative(reportsDir, dir), html: `${base}.html` }),
  );

  if (options.prerender !== false) {
    try {
      writeFileSync(html, await prerender(html));
    } catch (error) {
      console.warn(
        `The HTML report could not be prerendered. Quick Look may show a blank page: ${(error as Error).message}`,
      );
    }
  }
  return { dir: resolve(dir), html: resolve(html), base, missing };
}

const inlineScript = (report: unknown, files: unknown): string =>
  `window.RUN_REPORT = ${scriptJson(report)};\nwindow.RUN_FILES = ${scriptJson(files)};`;

function embeddedFiles(
  dir: string,
  files: string[],
): Record<string, { type: string; base64: string }> {
  return Object.fromEntries(
    files.flatMap((file) => {
      const path = join(dir, file);
      if (!existsSync(path)) return [];
      return [
        [
          file,
          {
            type:
              FILE_TYPES[extname(file).toLowerCase()] ??
              'text/plain;charset=utf-8',
            base64: readFileSync(path).toString('base64'),
          },
        ],
      ];
    }),
  );
}

export function latestReport(
  reportsDir = REPORTS_DIR,
): { dir: string; html: string; runStart?: number } | undefined {
  try {
    const value = JSON.parse(
      readFileSync(join(reportsDir, LATEST_REPORT_NAME), 'utf8'),
    ) as { dir: string; html: string };
    const dir = resolve(reportsDir, value.dir);
    const html = join(dir, value.html);
    if (
      !relative(resolve(reportsDir), dir) ||
      relative(resolve(reportsDir), dir).startsWith('..') ||
      basename(value.html) !== value.html ||
      !value.html.endsWith('.html') ||
      !existsSync(html)
    )
      return undefined;
    return { dir, html, runStart: readMarker(dir)?.runStart };
  } catch {
    return undefined;
  }
}

function printIndex(cases: ReportCase[]) {
  if (cases.length <= 12) return undefined;
  const counts = new Map<string, number>();
  for (const item of cases)
    counts.set(item.code, (counts.get(item.code) ?? 0) + 1);

  const features = new Map<string, Map<string, ReportCase[]>>();
  for (const item of cases) {
    const statuses =
      features.get(item.feature) ?? new Map<string, ReportCase[]>();
    const group = statuses.get(item.status) ?? [];
    group.push(item);
    statuses.set(item.status, group);
    features.set(item.feature, statuses);
  }
  const statusOrder = [
    'PASSED',
    'FAILED',
    'AMBIGUOUS',
    'UNDEFINED',
    'SKIPPED',
    'PENDING',
    'UNKNOWN',
  ];
  return [...features].flatMap(([feature, statuses]) =>
    [...statuses]
      .sort(([a], [b]) => statusOrder.indexOf(a) - statusOrder.indexOf(b))
      .map(([status, items]) => {
        const prefixes = new Map<string, string[]>();
        const variants: { code: string; name: string }[] = [];
        for (const { code, name, tags } of items) {
          const prefix = /^(.*-)\d+$/.exec(code)?.[1];
          if (!prefix || counts.get(code) !== 1 || !testCaseCode(tags)) {
            variants.push({ code, name });
            continue;
          }
          const codes = prefixes.get(prefix) ?? [];
          codes.push(code);
          prefixes.set(prefix, codes);
        }
        return {
          feature,
          status,
          count: items.length,
          codes: [...prefixes.values()].flatMap((codes) =>
            compactCodes(codes).split(', '),
          ),
          variants,
        };
      }),
  );
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"]/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char,
  );
}
