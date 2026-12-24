import { randomUUID } from 'node:crypto';

import type { Plugin } from '@cucumber/cucumber/api';

import { env as config } from '../../src/config/env.ts';
import {
  activeCycle,
  caseIdentity,
  LARGE_RUN,
  openCycle,
  recordRun,
  type Cycle,
  type PlannedCase,
} from './history.ts';
import { autoPrune } from './prune.ts';
import { toMillis, type Envelope } from './messages.ts';
import { historyAttempts } from './payload.ts';
import { testCaseCode } from './test-case.ts';

const plugin: Plugin = {
  type: 'plugin',
  coordinator({ operation, environment, on, transform }) {
    if (
      operation !== 'runCucumber' ||
      process.argv.some((arg) => arg === '--dry-run' || arg === '-d')
    )
      return;

    const { cwd, env, stderr } = environment;
    const envelopes: Envelope[] = [];
    let selected: PlannedCase[] = [];
    let cycle: Cycle | undefined;
    let startedAt = 0;
    let finishedAt: number | undefined;
    let success = false;
    let id: string = randomUUID();
    const save = () => {
      if (!startedAt || !selected.length) return;
      const { cases, retries } = historyAttempts(envelopes);
      if (!finishedAt && !cases.length && !retries.length) return;
      recordRun(
        cwd,
        {
          id,
          startedAt,
          finishedAt,
          runnerArchive: env.RUNNER_ARCHIVE_ID,
          baseUrl: config.baseUrl,
          phase: !finishedAt
            ? 'stopped'
            : success || cases.length
              ? 'finished'
              : 'failed',
          cases,
          ...(retries.length ? { retries } : {}),
        },
        cycle,
      );
    };

    transform('pickles:order', (items) => {
      selected = items.map(({ pickle }) => {
        const tags = pickle.tags.map((tag) => tag.name);
        return caseIdentity(pickle.uri, testCaseCode(tags) ?? '', pickle.name);
      });
      return items;
    });

    on('message', (envelope) => {
      if (envelope.testRunStarted && selected.length) {
        id = envelope.testRunStarted.id ?? id;
        startedAt = toMillis(envelope.testRunStarted.timestamp);
        try {
          cycle = env.CYCLE
            ? openCycle(cwd, env.CYCLE, selected, { reuse: true })
            : activeCycle(cwd);
        } catch (error) {
          cycle = undefined;
          stderr.write(
            `Could not use the regression cycle: ${(error as Error).message} This run will be saved as unassigned.\n`,
          );
        }
        if (cycle) {
          const scope = new Set(cycle.scope.map((item) => item.id));
          const outside = new Set(
            selected.flatMap((item) => (scope.has(item.id) ? [] : [item.id])),
          ).size;
          const total = new Set(selected.map((item) => item.id)).size;
          if (outside === total) {
            stderr.write(
              `No test in this run is in the scope of cycle "${cycle.name}". This run will be saved as unassigned.\n`,
            );
            cycle = undefined;
          } else if (outside)
            stderr.write(
              `${outside} of ${total} tests in this run ${outside === 1 ? 'is' : 'are'} outside the scope of cycle "${cycle.name}" and will not count toward it.\n`,
            );
        }
        if (!cycle && selected.length >= LARGE_RUN)
          stderr.write(
            `No active regression cycle for these ${selected.length} tests. This run will be saved as unassigned.\n`,
          );
      }
      if (
        envelope.gherkinDocument ||
        envelope.pickle ||
        envelope.hook ||
        envelope.testCase ||
        envelope.testCaseStarted ||
        envelope.testCaseFinished ||
        envelope.testStepFinished
      )
        envelopes.push(envelope as Envelope);

      if (envelope.testRunFinished) {
        finishedAt = toMillis(envelope.testRunFinished.timestamp);
        success = envelope.testRunFinished.success;
      }
    });

    const onExit = () => {
      try {
        save();
      } catch (error) {
        stderr.write(
          `Could not save regression history: ${(error as Error).message}\n`,
        );
      }
      try {
        const moved = autoPrune(cwd, { env });
        if (moved)
          stderr.write(
            `Retention: moved ${moved.folders.length} report folder(s) (${(moved.bytes / 1048576).toFixed(1)} MB) older than ${moved.days} days to ${moved.trash}\n`,
          );
      } catch (error) {
        stderr.write(`Retention skipped: ${(error as Error).message}\n`);
      }
    };
    process.once('exit', onExit);

    return () => {
      process.removeListener('exit', onExit);
      onExit();
    };
  },
};

export default plugin;
