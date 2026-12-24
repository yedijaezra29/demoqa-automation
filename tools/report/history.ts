import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { featureFolder } from './folder.ts';
import { type KnownDefect, readKnownDefects } from './known-defects.ts';
import {
  TRIAGE_GROUPS,
  triage,
  type TriageGroup,
  type TriageRule,
} from './triage.ts';

export const LARGE_RUN = 50;
export const HEALTH_DAYS = 7;
export const HISTORY_ATTEMPTS = 10;
const STALE_LOCK_MS = 60000;
const UNASSIGNED = '_unassigned';
const FAILED = new Set(['FAILED', 'AMBIGUOUS', 'UNDEFINED']);

export interface PlannedCase {
  id: string;
  code: string;
  name: string;
  feature: string;
}

export interface Attempt extends PlannedCase {
  status: string;
  startedAt: number;
  message?: string;
  errorType?: string;
  failedStep?: string;
  tags?: string[];
  evidence?: string[];
}

export interface RecordedRun {
  id: string;
  startedAt: number;
  finishedAt?: number;
  phase: 'finished' | 'failed' | 'stopped';
  cases: Attempt[];
  retries?: Attempt[];
  runnerArchive?: string;
  baseUrl?: string;
}

export interface Cycle {
  id: string;
  name: string;
  openedAt: number;
  closedAt?: number;
  scope: PlannedCase[];
}

export interface CycleSummary {
  cycle?: string;
  planned: number;
  executed: number;
  passed: number;
  failed: number;
  groups: Record<TriageGroup, number>;
  features: {
    feature: string;
    planned: number;
    executed: number;
    failed: number;
  }[];
  trend: { cycle: string; executed: number; planned: number; passed: number }[];
}

interface Cycles {
  active?: string;
  cycles: Cycle[];
}

export function caseIdentity(
  file: string,
  code: string,
  name: string,
): PlannedCase {
  const path = file.replace(/\\/g, '/').replace(/^\.\//, '');
  const feature = featureFolder(path) ?? basename(path, '.feature');
  const id = JSON.stringify([path, code, name]);
  return { id, code, name, feature };
}

export function executed(status: string): boolean {
  return status === 'PASSED' || FAILED.has(status);
}

export function healthStatus(status: string): string {
  return FAILED.has(status) ? 'FAILED' : status;
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function readCycles(root: string): Cycles {
  return readJson<Cycles>(join(root, 'history/cycles.json')) ?? { cycles: [] };
}

export function withCycleLock<T>(
  root: string,
  update: (state: Cycles) => T,
): T {
  const dir = join(root, 'history');
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, '.cycles.lock');
  const acquire = () => {
    try {
      mkdirSync(lock);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return false;
    }
  };
  if (!acquire()) {
    const held = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (held !== undefined && Date.now() - held >= STALE_LOCK_MS) {
      const stale = `${lock}.${randomUUID()}`;
      try {
        renameSync(lock, stale);
        rmSync(stale, { recursive: true, force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    if (!acquire())
      throw new Error('Another process is updating cycles. Try again.');
  }
  try {
    return update(readCycles(root));
  } finally {
    rmSync(lock, { recursive: true });
  }
}

export function activeCycle(root: string): Cycle | undefined {
  const state = readCycles(root);
  return state.cycles.find((item) => item.id === state.active);
}

export function cycleName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u.test(name))
    throw new Error(
      'Use a cycle name of 1 to 64 letters, numbers, spaces, dots, hyphens or underscores.',
    );
  return name;
}

export function openCycle(
  root: string,
  value: unknown,
  scope: PlannedCase[],
  { reuse = false, now = Date.now() } = {},
): Cycle {
  const name = cycleName(value);
  if (!scope.length) throw new Error('Select at least one test for the cycle.');
  return withCycleLock(root, (state) => {
    const existing = state.cycles.find(
      (item) => item.name.toLowerCase() === name.toLowerCase(),
    );
    if (reuse && existing && existing.id === state.active) return existing;
    if (state.active)
      throw new Error('Close the active cycle before opening another one.');
    if (existing) throw new Error('This cycle name is already in use.');
    const slug = name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const result: Cycle = {
      id: `${slug || 'cycle'}-${randomUUID().slice(0, 8)}`,
      name,
      openedAt: now,
      scope: [...new Map(scope.map((item) => [item.id, item])).values()],
    };
    state.active = result.id;
    state.cycles.push(result);
    writeJson(join(root, 'history/cycles.json'), state);
    return result;
  });
}

export function closeCycle(root: string, id: unknown, now = Date.now()): void {
  withCycleLock(root, (state) => {
    const cycle = state.cycles.find((item) => item.id === state.active);
    if (!cycle || cycle.id !== id)
      throw new Error('The active cycle changed. Reload its status.');
    cycle.closedAt = now;
    delete state.active;
    writeJson(join(root, 'history/cycles.json'), state);
  });
}

function runsDir(root: string, cycle?: string): string {
  return join(root, 'history', cycle ?? UNASSIGNED, 'runs');
}

function runFile(root: string, id: string, cycle?: string): string {
  if (!/^[\w-]{1,100}$/.test(id)) throw new Error('Invalid run ID.');
  return join(runsDir(root, cycle), `${id}.json`);
}

export function recordRun(root: string, run: RecordedRun, cycle?: Cycle): void {
  writeJson(runFile(root, run.id, cycle?.id), run);
}

export function attachRun(
  root: string,
  value: unknown,
  expectedCycle: unknown,
): void {
  withCycleLock(root, (state) => {
    const cycle = state.cycles.find((item) => item.id === state.active);
    if (!cycle || cycle.id !== expectedCycle)
      throw new Error('The active cycle changed. Reload its status.');
    if (typeof value !== 'string') throw new Error('Select a run to add.');
    const source = runFile(root, value);
    const target = runFile(root, value, cycle.id);
    if (existsSync(target)) return;
    if (!existsSync(source))
      throw new Error('This run is no longer unassigned.');
    const run = readJson<RecordedRun>(source);
    const scope = new Set(cycle.scope.map((item) => item.id));
    if (!run?.cases.some((item) => scope.has(item.id)))
      throw new Error('This run has no tests in the active cycle’s scope.');
    mkdirSync(dirname(target), { recursive: true });
    renameSync(source, target);
  });
}

export function readRuns(root: string, cycle?: string): RecordedRun[] {
  const dir = runsDir(root, cycle);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => {
      const run = readJson<RecordedRun>(join(dir, file));
      return run ? [run] : [];
    })
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
}

export function historyRevision(root: string): string {
  const dir = join(root, 'history');
  if (!existsSync(dir)) return '';
  const modified = (file: string) =>
    statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const runs = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => modified(join(dir, entry.name, 'runs')));
  return [modified(join(dir, 'cycles.json')), ...runs].join(':');
}

export function allRuns(root: string, cycles = readCycles(root).cycles) {
  const unassigned = readRuns(root);
  const byCycle = new Map(cycles.map(({ id }) => [id, readRuns(root, id)]));
  const unique = new Map(
    [...unassigned, ...[...byCycle.values()].flat()].map((run) => [
      run.id,
      run,
    ]),
  );
  return {
    unassigned,
    byCycle,
    runs: [...unique.values()].sort(
      (a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id),
    ),
  };
}

export function cycleResults(
  scope: PlannedCase[],
  runs: RecordedRun[],
): Map<string, Attempt> {
  const planned = new Set(scope.map((item) => item.id));
  const latest = new Map<string, Attempt>();
  for (const run of runs)
    for (const item of run.cases)
      if (planned.has(item.id) && executed(item.status))
        latest.set(item.id, item);
  return latest;
}

export function summarizeCycle(
  scope: PlannedCase[],
  results: Map<string, Attempt>,
  rules: TriageRule[],
  cycle?: string,
  known: Record<string, KnownDefect> = readKnownDefects(),
): CycleSummary {
  const { counts } = triage(
    [...results.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((item) => ({
        ...item,
        key: item.id,
      })),
    rules,
    known,
  );
  const features = new Map<string, CycleSummary['features'][number]>();
  let passed = 0;
  const planned = [...new Map(scope.map((item) => [item.id, item])).values()];
  for (const item of planned) {
    const feature = features.get(item.feature) ?? {
      feature: item.feature,
      planned: 0,
      executed: 0,
      failed: 0,
    };
    feature.planned++;
    const result = results.get(item.id);
    if (result) {
      feature.executed++;
      if (result.status === 'PASSED') passed++;
      else feature.failed++;
    }
    features.set(item.feature, feature);
  }
  return {
    cycle,
    planned: planned.length,
    executed: results.size,
    passed,
    failed: results.size - passed,
    groups: Object.fromEntries(
      TRIAGE_GROUPS.map((group) => [group, counts[group].cases]),
    ) as CycleSummary['groups'],
    features: [...features.values()].sort(
      (a, b) => b.failed - a.failed || a.feature.localeCompare(b.feature),
    ),
    trend: [],
  };
}

export function cycleTrend(
  cycles: Cycle[],
  byCycle: Map<string, RecordedRun[]>,
) {
  return cycles
    .filter((item) => item.closedAt !== undefined)
    .sort((a, b) => a.closedAt! - b.closedAt!)
    .slice(-6)
    .map((item) => {
      const results = cycleResults(item.scope, byCycle.get(item.id) ?? []);
      return {
        cycle: item.name,
        planned: item.scope.length,
        executed: results.size,
        passed: [...results.values()].filter(
          (result) => result.status === 'PASSED',
        ).length,
      };
    });
}

export function reportOverview(
  root: string,
  startedAt: number,
  cases: Attempt[],
  rules: TriageRule[],
) {
  const state = readCycles(root);
  const history = allRuns(root, state.cycles);
  const cycle = state.cycles.find((item) =>
    history.byCycle.get(item.id)?.some((run) => run.startedAt === startedAt),
  );
  const summary = cycle
    ? summarizeCycle(
        cycle.scope,
        cycleResults(cycle.scope, history.byCycle.get(cycle.id) ?? []),
        rules,
        cycle.name,
      )
    : summarizeCycle(
        cases,
        new Map(
          cases
            .filter((item) => executed(item.status))
            .map((item) => [item.id, item]),
        ),
        rules,
      );
  summary.trend = cycleTrend(state.cycles, history.byCycle);
  return summary;
}
