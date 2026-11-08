import { isAbsolute, relative, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type {
  Envelope,
  GherkinDocument,
  Pickle,
  SourceReference,
  TestCase,
} from '@cucumber/messages';

import { reasons } from './failure-message.ts';

export const problemMatcher = {
  owner: 'demoqa-test',
  source: 'Demoqa test',
  severity: 'error',
  applyTo: 'allDocuments',
  fileLocation: 'absolute',
  pattern: {
    regexp: '^TEST_ERROR: (.+):(\\d+):(\\d+): (.+)$',
    file: 1,
    line: 2,
    column: 3,
    message: 4,
  },
};

interface Location {
  file: string;
  line: number;
  column: number;
}

export class VSCodeProblems {
  private readonly pickles = new Map<string, Pickle>();
  private readonly cases = new Map<string, TestCase>();
  private readonly runs = new Map<string, string>();
  private readonly definitions = new Map<string, SourceReference>();
  private readonly nodes = new Map<string, Location>();
  private readonly problems = new Map<string, Set<string>>();

  private readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
  }

  accept(event: Envelope): string[] {
    if (event.gherkinDocument) this.index(event.gherkinDocument);
    if (event.pickle) this.pickles.set(event.pickle.id, event.pickle);
    if (event.testCase) this.cases.set(event.testCase.id, event.testCase);
    if (event.stepDefinition) {
      this.definitions.set(
        event.stepDefinition.id,
        event.stepDefinition.sourceReference,
      );
    }
    if (event.testCaseStarted) {
      const started = event.testCaseStarted;
      this.runs.set(started.id, started.testCaseId);
      this.problems.set(started.testCaseId, new Set());
    }
    const finished = event.testStepFinished;
    if (finished?.testStepResult.status === 'FAILED') {
      const caseId = this.runs.get(finished.testCaseStartedId);
      const testCase = caseId && this.cases.get(caseId);
      const pickle = testCase && this.pickles.get(testCase.pickleId);
      if (testCase && pickle) {
        const step = testCase.testSteps.find(
          (item) => item.id === finished.testStepId,
        );
        const pickleStep = pickle.steps.find(
          (item) => item.id === step?.pickleStepId,
        );
        const feature = this.nodes.get(
          pickleStep?.astNodeIds[0] ?? pickle.astNodeIds.at(-1) ?? '',
        );
        const definitions = (step?.stepDefinitionIds ?? []).flatMap((id) => {
          const ref = this.definitions.get(id);
          const found =
            ref &&
            this.location(ref.uri, ref.location?.line, ref.location?.column);
          return found ? [found] : [];
        });
        const message =
          finished.testStepResult.message ?? 'Failed without an error message';
        const frames = this.frames(message);
        const targets = [feature, ...definitions, ...frames].filter(
          (item): item is Location => Boolean(item),
        );
        const tc =
          pickle.tags
            .filter((tag) => /^@[A-Z][A-Z0-9]*-\d/.test(tag.name))
            .map((tag) => tag.name)
            .join(' ') || pickle.name;
        const messages = reasons(message);
        for (const target of targets) {
          for (const reason of messages) {
            this.problems
              .get(testCase.id)
              ?.add(this.line(target, `${tc}: ${reason}`));
          }
        }
      }
    }
    if (event.testCaseFinished && !event.testCaseFinished.willBeRetried) {
      const id = this.runs.get(event.testCaseFinished.testCaseStartedId);
      return id ? [...(this.problems.get(id) ?? [])] : [];
    }
    return [];
  }

  all(): string[] {
    return [...this.problems.values()].flatMap((items) => [...items]);
  }

  private index(document: GherkinDocument): void {
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const value = node as Record<string, unknown>;
      const position = value.location as
        { line: number; column?: number } | undefined;
      if (typeof value.id === 'string' && position) {
        const found = this.location(
          document.uri,
          position.line,
          position.column,
        );
        if (found) this.nodes.set(value.id, found);
      }
      for (const child of Object.values(value)) {
        if (Array.isArray(child)) child.forEach(visit);
        else if (child && typeof child === 'object') visit(child);
      }
    };
    visit(document.feature);
  }

  private location(
    uri: string | undefined,
    line = 1,
    column = 1,
  ): Location | undefined {
    if (!uri) return undefined;
    let file = uri.startsWith('file:')
      ? fileURLToPath(uri)
      : isAbsolute(uri)
        ? uri
        : resolve(this.root, uri);
    try {
      file = realpathSync(file);
    } catch {}
    if (
      !/^(features|components|src|support)[/\\]/.test(relative(this.root, file))
    )
      return undefined;
    return { file, line, column };
  }

  private frames(message: string): Location[] {
    return message.split('\n').flatMap((line) => {
      const match =
        /(?:\(|\s)((?:file:\/\/\/|\/|[A-Za-z]:\\).*?):(\d+):(\d+)\)?$/.exec(
          line,
        );
      if (!match) return [];
      const found = this.location(match[1], +match[2], +match[3]);
      return found && !relative(this.root, found.file).startsWith('src/core/')
        ? [found]
        : [];
    });
  }

  private line(target: Location, message: string): string {
    return `TEST_ERROR: ${target.file}:${target.line}:${target.column}: ${message.replace(/[\r\n\t]+/g, ' ')}`;
  }
}
