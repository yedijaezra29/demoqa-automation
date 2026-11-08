import type { Envelope } from '@cucumber/messages';

import { nodeLines, type Case } from './catalog.ts';

export interface StepProgress {
  text: string;
  status: string;
  message?: string;
}

export interface CaseProgress {
  id: string;
  status: string;
  steps: StepProgress[];
  error?: string;
}

export class Progress {
  readonly cases: CaseProgress[];
  private readonly locations = new Map<string, number>();
  private readonly pickles = new Map<string, NonNullable<Envelope['pickle']>>();
  private readonly tests = new Map<string, NonNullable<Envelope['testCase']>>();
  private readonly started = new Map<
    string,
    { test: string; item: CaseProgress }
  >();

  constructor(cases: Case[]) {
    this.cases = cases.map((item) => ({
      id: item.id,
      status: 'QUEUED',
      steps: item.steps.map((text) => ({ text, status: 'PENDING' })),
    }));
  }

  accept(envelope: Envelope): void {
    if (envelope.gherkinDocument) {
      for (const [id, location] of nodeLines(envelope.gherkinDocument))
        this.locations.set(id, location.line);
    }
    if (envelope.pickle) this.pickles.set(envelope.pickle.id, envelope.pickle);
    if (envelope.testCase)
      this.tests.set(envelope.testCase.id, envelope.testCase);
    if (envelope.testCaseStarted) {
      const start = envelope.testCaseStarted;
      const test = this.tests.get(start.testCaseId);
      const pickle = test && this.pickles.get(test.pickleId);
      const line = pickle && this.locations.get(pickle.astNodeIds.at(-1) ?? '');
      const item =
        pickle &&
        this.cases.find(
          (entry) => entry.id === `${pickle.uri.replace(/\\/g, '/')}:${line}`,
        );
      if (item) {
        item.status = 'RUNNING';
        this.started.set(start.id, { test: start.testCaseId, item });
      }
    }
    if (envelope.testStepFinished) {
      const finish = envelope.testStepFinished;
      const active = this.started.get(finish.testCaseStartedId);
      if (!active) return;
      const test = this.tests.get(active.test);
      const step = test?.testSteps.find(
        (item) => item.id === finish.testStepId,
      );
      const pickle = test && this.pickles.get(test.pickleId);
      const index =
        pickle?.steps.findIndex((item) => item.id === step?.pickleStepId) ?? -1;
      const result = finish.testStepResult;
      if (index >= 0 && active.item.steps[index]) {
        Object.assign(active.item.steps[index], {
          status: result.status,
          message: result.message,
        });
      }
      if (result.status !== 'PASSED' && result.status !== 'SKIPPED') {
        active.item.error ??= result.message ?? `Step/hook ${result.status}`;
      }
    }
    if (envelope.testStepStarted) {
      const start = envelope.testStepStarted;
      const active = this.started.get(start.testCaseStartedId);
      const test = active && this.tests.get(active.test);
      const step = test?.testSteps.find((item) => item.id === start.testStepId);
      const pickle = test && this.pickles.get(test.pickleId);
      const index =
        pickle?.steps.findIndex((item) => item.id === step?.pickleStepId) ?? -1;
      if (active && index >= 0 && active.item.steps[index])
        active.item.steps[index].status = 'RUNNING';
    }
    if (envelope.testCaseFinished) {
      const active = this.started.get(
        envelope.testCaseFinished.testCaseStartedId,
      );
      if (!active) return;
      active.item.status = active.item.error
        ? 'FAILED'
        : active.item.steps.some((step) => step.status === 'SKIPPED')
          ? 'SKIPPED'
          : active.item.steps.every((step) => step.status === 'PASSED')
            ? 'PASSED'
            : 'INCOMPLETE';
    }
  }

  finish(interrupted: boolean): void {
    for (const item of this.cases) {
      if (item.status === 'RUNNING' || item.status === 'QUEUED') {
        item.status = interrupted ? 'INTERRUPTED' : 'NOT_RUN';
      }
      for (const step of item.steps) {
        if (step.status === 'RUNNING')
          step.status = interrupted ? 'INTERRUPTED' : 'INCOMPLETE';
      }
    }
  }
}
