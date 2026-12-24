import {
  allRuns,
  cycleResults,
  cycleTrend,
  executed,
  HEALTH_DAYS,
  healthStatus,
  HISTORY_ATTEMPTS,
  readCycles,
  summarizeCycle,
  type Attempt,
  type RecordedRun,
} from '../report/history.ts';
import { readTriageRules } from '../report/triage.ts';
import { triageRulesFile } from './diagnostics.ts';

function runInfo(run: RecordedRun) {
  return {
    id: run.id,
    phase: run.phase,
    baseUrl: run.baseUrl,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    total: run.cases.length,
    passed: run.cases.filter((item) => item.status === 'PASSED').length,
    failed: run.cases.filter((item) => healthStatus(item.status) === 'FAILED')
      .length,
  };
}

export function readHistory(root: string, now = Date.now(), days?: number) {
  const state = readCycles(root);
  const active = state.cycles.find((item) => item.id === state.active);
  const { runs, unassigned, byCycle } = allRuns(root, state.cycles);
  const cycleRuns = active ? (byCycle.get(active.id) ?? []) : runs;
  const cutoff = now - (days ?? HEALTH_DAYS) * 86400000;
  const scopedRuns =
    active && days === undefined
      ? cycleRuns
      : cycleRuns.filter((run) => run.startedAt >= cutoff);
  const latest = active
    ? cycleResults(active.scope, scopedRuns)
    : new Map<string, Attempt>();
  const scope = new Map((active?.scope ?? []).map((item) => [item.id, item]));
  if (!active)
    for (const run of scopedRuns) {
      for (const item of run.cases) {
        scope.set(item.id, item);
        if (executed(item.status)) latest.set(item.id, item);
      }
    }
  const observed = new Map<string, Attempt>();
  for (const run of scopedRuns)
    for (const item of run.cases)
      if (
        (!active || (scope.has(item.id) && !executed(item.status))) &&
        !latest.has(item.id)
      )
        observed.set(item.id, item);

  const summary = summarizeCycle(
    [...scope.values()],
    latest,
    readTriageRules(triageRulesFile(root)),
    active?.name,
  );
  summary.trend = cycleTrend(
    days === undefined
      ? state.cycles
      : state.cycles.filter((cycle) => (cycle.closedAt ?? 0) >= cutoff),
    byCycle,
  );

  const results = new Map<
    string,
    { run: string; code: string; status: string; startedAt: number }[]
  >();
  for (const run of [...(days === undefined ? runs : scopedRuns)].reverse()) {
    for (const item of run.cases) {
      const attempts = results.get(item.id) ?? [];
      if (attempts.length < HISTORY_ATTEMPTS)
        attempts.push({
          run: run.id,
          code: item.code,
          status: healthStatus(item.status),
          startedAt: item.startedAt || run.startedAt,
        });
      results.set(item.id, attempts);
    }
  }

  return {
    days,
    active: active && {
      id: active.id,
      name: active.name,
      scope: active.scope.map((item) => item.id),
    },
    overview: summary,
    unassigned: unassigned.slice(-30).reverse().map(runInfo),
    runs: scopedRuns.slice(-10).reverse().map(runInfo),
    latest: Object.fromEntries(
      [...observed, ...latest].map(([id, item]) => [
        id,
        { status: healthStatus(item.status), startedAt: item.startedAt },
      ]),
    ),
    cycleLatest:
      active && days !== undefined
        ? Object.fromEntries(
            [...cycleResults(active.scope, cycleRuns)].map(([id, item]) => [
              id,
              healthStatus(item.status),
            ]),
          )
        : undefined,
    results: Object.fromEntries(results),
  };
}
