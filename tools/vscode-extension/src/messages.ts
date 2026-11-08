import { isAbsolute, join, relative } from 'node:path';

import type {
  Envelope,
  Pickle,
  TestCase,
  TestStepResultStatus,
} from '@cucumber/messages';

export type Status = `${TestStepResultStatus}`;

const RANK: Record<Status, number> = {
  UNKNOWN: 0,
  PASSED: 1,
  SKIPPED: 2,
  PENDING: 3,
  UNDEFINED: 4,
  AMBIGUOUS: 5,
  FAILED: 6,
};

export interface StepResult {
  scenario: string;
  step?: string;
  hook?: string;
  status: Status;
  duration: number;
  message?: string;
  stack?: string;
}

export interface Listener {
  runStarted(scenarios?: string[]): void;
  caseStarted(id: string): void;
  stepFinished(result: StepResult): void;
  caseFinished(
    id: string,
    status: Status,
    duration: number,
    retried: boolean,
  ): void;
  runFinished(): void;
}

interface Running {
  scenario: string;
  status: Status;
  startedAt: number;
  steps: Map<string, { step?: string; hook?: string }>;
}

export class RunReader {
  private readonly lines = new Map<string, number>();
  private readonly pickles = new Map<string, Pickle>();
  private readonly cases = new Map<string, TestCase>();
  private readonly hooks = new Map<string, string>();
  private readonly running = new Map<string, Running>();
  private planning = false;

  constructor(
    private readonly root: string,
    private readonly listener: Listener,
  ) {}

  accept(value: unknown): void {
    const event = value as Envelope;
    if (event.gherkinDocument) {
      const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        const node = value as Record<string, unknown>;
        if (typeof node.id === 'string' && node.location)
          this.lines.set(node.id, (node.location as { line: number }).line);
        for (const child of Object.values(node)) {
          if (Array.isArray(child)) child.forEach(visit);
          else if (child && typeof child === 'object') visit(child);
        }
      };
      visit(event.gherkinDocument.feature);
    }
    if (event.pickle) this.pickles.set(event.pickle.id, event.pickle);
    if (event.hook) this.hooks.set(event.hook.id, event.hook.name ?? 'Hook');
    if (event.testCase) {
      this.cases.set(event.testCase.id, event.testCase);
    }
    if (event.testRunStarted) this.planning = true;
    if (event.testCaseStarted) {
      this.startPlannedRun();
      const started = event.testCaseStarted;
      const testCase = this.cases.get(started.testCaseId);
      const pickle = testCase && this.pickles.get(testCase.pickleId);
      if (testCase && pickle) {
        const scenario = this.scenarioId(pickle);
        const steps = new Map<string, { step?: string; hook?: string }>();
        for (const step of testCase.testSteps) {
          const pickleStep = pickle.steps.find(
            (item) => item.id === step.pickleStepId,
          );
          const line = pickleStep && this.lines.get(pickleStep.astNodeIds[0]);
          steps.set(
            step.id,
            step.hookId
              ? { hook: this.hooks.get(step.hookId) ?? 'Hook' }
              : { step: line ? `${scenario}:${line}` : undefined },
          );
        }
        this.running.set(started.id, {
          scenario,
          steps,
          status: 'PASSED',
          startedAt: millis(started.timestamp),
        });
        this.listener.caseStarted(scenario);
      }
    }
    if (event.testStepFinished) {
      const finished = event.testStepFinished;
      const state = this.running.get(finished.testCaseStartedId);
      const target = state?.steps.get(finished.testStepId);
      if (state && target) {
        const result = finished.testStepResult;
        if (RANK[result.status] > RANK[state.status])
          state.status = result.status;
        this.listener.stepFinished({
          scenario: state.scenario,
          ...target,
          status: result.status,
          duration: millis(result.duration),
          message: result.message,
          stack: result.exception?.stackTrace ?? result.message,
        });
      }
    }
    if (event.testCaseFinished) {
      const finished = event.testCaseFinished;
      const state = this.running.get(finished.testCaseStartedId);
      if (state) {
        this.listener.caseFinished(
          state.scenario,
          state.status,
          millis(finished.timestamp) - state.startedAt,
          finished.willBeRetried,
        );
        this.running.delete(finished.testCaseStartedId);
      }
    }
    if (event.testRunFinished) {
      this.startPlannedRun();
      this.listener.runFinished();
    }
  }

  private startPlannedRun(): void {
    if (!this.planning) return;
    this.planning = false;
    const scenarios = [...this.cases.values()].flatMap((testCase) => {
      const pickle = this.pickles.get(testCase.pickleId);
      return pickle ? [this.scenarioId(pickle)] : [];
    });
    this.listener.runStarted([...new Set(scenarios)]);
  }

  private scenarioId(pickle: Pickle): string {
    const file = relative(
      this.root,
      isAbsolute(pickle.uri) ? pickle.uri : join(this.root, pickle.uri),
    )
      .split('\\')
      .join('/');
    const declaration = this.lines.get(pickle.astNodeIds[0]) ?? 1;
    const row = pickle.astNodeIds[1] && this.lines.get(pickle.astNodeIds[1]);
    return `${file}:${declaration}${row ? ':' + row : ''}`;
  }
}

function millis(value: { seconds: number; nanos: number }): number {
  return value.seconds * 1000 + value.nanos / 1e6;
}
