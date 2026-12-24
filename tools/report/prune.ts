import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { reportsInUse } from './clean.ts';
import { readMarker } from './folder.ts';
import { allRuns, readCycles, withCycleLock } from './history.ts';
import { latestReport } from './writer.ts';

export const PREVIEW_KEEP_DAYS = 30;
const DAY = 86400000;

export function parseDays(value: unknown, error: string): number {
  const days =
    typeof value === 'number' ||
    (typeof value === 'string' && /^\d+$/.test(value))
      ? Number(value)
      : NaN;
  if (!Number.isInteger(days) || days < 1 || days > 36500)
    throw new Error(error);
  return days;
}

export function keepDays(value: unknown): number {
  return parseDays(value, 'Enter a retention period from 1 to 36500 days.');
}

export function readRetentionDays(root: string): number {
  try {
    const settings = JSON.parse(
      readFileSync(join(root, 'history/retention.json'), 'utf8'),
    );
    return keepDays(settings?.days);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      process.stderr.write(
        `Retention: could not read history/retention.json; using ${PREVIEW_KEEP_DAYS} days.\n`,
      );
    return PREVIEW_KEEP_DAYS;
  }
}

export function writeRetentionDays(root: string, value: unknown): number {
  const days = keepDays(value);
  const file = join(root, 'history/retention.json');
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ days }), { mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return days;
}

function folderSize(path: string): number {
  return readdirSync(path, { withFileTypes: true }).reduce((sum, item) => {
    const file = join(path, item.name);
    return (
      sum +
      (item.isDirectory()
        ? folderSize(file)
        : item.isFile()
          ? lstatSync(file).size
          : 0)
    );
  }, 0);
}

export function pruneReports(
  root: string,
  days: number,
  {
    apply = false,
    expected,
    now = Date.now(),
    trash,
  }: {
    apply?: boolean;
    expected?: string;
    now?: number;
    trash?: string;
  } = {},
) {
  const cutoff = now - keepDays(days) * DAY;
  const reports = join(root, 'reports');
  const preview = (state: ReturnType<typeof readCycles>) => {
    if (apply && reportsInUse(reports))
      throw new Error('Wait for the current run to finish.');
    const history = allRuns(root, state.cycles);
    const protectedIds = new Set<string>();
    for (const cycle of state.cycles)
      if (cycle.closedAt === undefined)
        for (const run of history.byCycle.get(cycle.id) ?? [])
          protectedIds.add(run.id);
    const protectedDates = new Set(
      history.runs
        .filter((run) => protectedIds.has(run.id))
        .map((run) => run.startedAt),
    );
    const protectedArchives = new Set(
      history.runs
        .filter((run) => protectedIds.has(run.id))
        .map((run) => run.runnerArchive),
    );
    const latest = latestReport(reports)?.dir;
    const candidates = new Map<string, number>();
    const managedRunner =
      lstatSync(reports, { throwIfNoEntry: false })?.isDirectory() &&
      lstatSync(join(reports, 'ui-runs'), {
        throwIfNoEntry: false,
      })?.isDirectory();
    for (const item of archivedReports(root))
      if (item.folder !== latest && !protectedDates.has(item.startedAt))
        candidates.set(item.folder, item.startedAt);
    for (const run of history.runs) {
      if (protectedIds.has(run.id)) continue;
      const time = run.finishedAt ?? run.startedAt;
      if (
        managedRunner &&
        run.runnerArchive &&
        !protectedArchives.has(run.runnerArchive) &&
        /^[\w-]{1,100}$/.test(run.runnerArchive)
      ) {
        const archive = join(reports, 'ui-runs', run.runnerArchive);
        if (
          existsSync(join(archive, 'summary.json')) &&
          !existsSync(join(archive, 'previous-shots'))
        )
          candidates.set(archive, time);
      }
    }

    const folders = [...candidates]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([folder, startedAt]) => {
        if (startedAt >= cutoff || !existsSync(folder)) return [];
        const stat = lstatSync(folder, { throwIfNoEntry: false });
        if (!stat?.isDirectory() || stat.mtimeMs >= cutoff) return [];
        return [
          {
            folder,
            path: relative(root, folder),
            bytes: folderSize(folder),
            modifiedAt: stat.mtimeMs,
          },
        ];
      });
    const signature = createHash('sha256')
      .update(
        JSON.stringify([
          days,
          folders.map(({ path, bytes, modifiedAt }) => [
            path,
            bytes,
            modifiedAt,
          ]),
        ]),
      )
      .digest('hex');
    if (apply && expected !== undefined && signature !== expected)
      throw new Error('The prune list changed. Preview it again.');
    if (apply)
      for (const { folder } of folders)
        if (trash) moveFolder(folder, join(trash, relative(root, folder)));
        else rmSync(folder, { recursive: true });
    return {
      folders: folders.map(({ path, bytes }) => ({ path, bytes })),
      bytes: folders.reduce((sum, item) => sum + item.bytes, 0),
      signature,
      applied: apply,
    };
  };
  return apply ? withCycleLock(root, preview) : preview(readCycles(root));
}

function archivedReports(root: string) {
  const dir = join(root, 'reports');
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((day) => day.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(day.name))
    .flatMap((day) =>
      readdirSync(join(dir, day.name), { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && /^test-report(?:-|$)/.test(entry.name),
        )
        .flatMap((entry) => {
          const folder = join(dir, day.name, entry.name);
          const marker = readMarker(folder);
          return marker && marker.runStart > 0
            ? [{ folder, startedAt: marker.runStart }]
            : [];
        }),
    );
}

function moveFolder(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true });
  }
}

function trashFolder(trashRoot: string, now: number): string {
  const time = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  const base = join(
    trashRoot,
    `demoqa-reports-${time.getFullYear()}${pad(time.getMonth() + 1)}${pad(time.getDate())}-${pad(time.getHours())}${pad(time.getMinutes())}${pad(time.getSeconds())}`,
  );
  let folder = base;
  for (let n = 2; existsSync(folder); n++) folder = `${base}-${n}`;
  return folder;
}

export function autoPrune(
  root: string,
  {
    env = process.env,
    now = Date.now(),
    trashRoot = process.platform === 'darwin'
      ? join(homedir(), '.Trash')
      : undefined,
  }: {
    env?: NodeJS.ProcessEnv;
    now?: number;
    trashRoot?: string;
  } = {},
) {
  if (env.AUTO_PRUNE === '0' || !trashRoot || !existsSync(trashRoot))
    return undefined;
  const days = readRetentionDays(root);
  const trash = trashFolder(trashRoot, now);
  const result = pruneReports(root, days, {
    apply: true,
    now,
    trash,
  });
  return result.folders.length ? { ...result, days, trash } : undefined;
}
