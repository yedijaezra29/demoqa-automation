import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

import { reasons } from '../report/failure-message.ts';
import { readTriageRules, triage } from '../report/triage.ts';
import { knownResult, readKnownDefects } from '../report/known-defects.ts';
import type { RunState } from './runner.ts';

export function sourceLink(
  root: string,
  file: string,
  line: number,
  column = 1,
) {
  const absolute = resolve(root, file);
  const path = relative(root, absolute).replace(/\\/g, '/');
  if (
    isAbsolute(path) ||
    !/^(features|components|src|support)\/.+\.(?:feature|[cm]?[jt]s)$/.test(
      path,
    ) ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    !Number.isSafeInteger(column) ||
    column < 1
  )
    return undefined;
  const encoded = absolute
    .replace(/\\/g, '/')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return {
    file: path,
    line,
    column,
    label: `${path}:${line}${column > 1 ? `:${column}` : ''}`,
    href: `vscode://file/${encoded.replace(/^\//, '')}:${line}:${column}`,
    available: existsSync(absolute),
  };
}

export function messageLinks(root: string, message: string) {
  const pattern =
    /(?:\(([^\n()]+\.(?:feature|[cm]?[jt]s)):(\d+):(\d+)\)|((?:[A-Za-z]:[\\/]|\/|(?:features|components|src|support)\/)[^\n()]*?\.(?:feature|[cm]?[jt]s)):(\d+)(?::(\d+))?)/g;
  return [...message.matchAll(pattern)].flatMap((match) => {
    const location = sourceLink(
      root,
      match[1] ?? match[4],
      Number(match[2] ?? match[5]),
      Number(match[3] ?? match[6] ?? 1),
    );
    return location
      ? [{ start: match.index, end: match.index + match[0].length, location }]
      : [];
  });
}

export function triageRulesFile(root: string): string {
  return join(root, 'tools/report/triage-rules.json');
}

export function runTriage(root: string, state: RunState) {
  const plan = new Map(
    (state.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  return triage(
    state.cases.map((item, index) => {
      const info = plan.get(item.id);
      const failure = item.screenshots
        .map((shot) => shot.failure)
        .lastIndexOf(true);
      const shot = failure >= 0 ? failure : item.screenshots.length - 1;
      return {
        key: item.id,
        code: info?.code || item.id,
        status: item.status,
        message: item.error,
        errorType: item.errorType,
        shot:
          state.id && item.status === 'FAILED' && shot >= 0
            ? `/api/screenshot?run=${encodeURIComponent(state.id)}&case=${index}&n=${shot}`
            : undefined,
      };
    }),
    readTriageRules(triageRulesFile(root)),
    readKnownDefects(),
  );
}

export function diagnosticState(root: string, state: RunState) {
  const planned = new Map(state.plan?.cases.map((item) => [item.id, item]));
  const known = readKnownDefects();
  const triageResult = runTriage(root, state);
  const groupOf = new Map(
    triageResult.causes.flatMap((cause) =>
      cause.keys.map((key) => [key, cause.group] as const),
    ),
  );
  return {
    ...state,
    triage: triageResult,
    logLinks: messageLinks(root, state.log),
    cases: state.cases.map((item) => ({
      ...item,
      known: knownResult(
        {
          code: planned.get(item.id)?.code ?? '',
          status: item.status,
          message: item.error,
          errorType: item.errorType,
        },
        known,
        groupOf.get(item.id),
      ),
      reasons: item.error ? reasons(item.error) : [],
      links: messageLinks(root, item.error ?? '').map(
        (entry) => entry.location,
      ),
      steps: item.steps.map((step) => ({
        ...step,
        reasons: step.message ? reasons(step.message) : [],
        links: messageLinks(root, step.message ?? '').map(
          (entry) => entry.location,
        ),
      })),
      scenario: (() => {
        const info = planned.get(item.id);
        return info && sourceLink(root, info.file, info.line);
      })(),
    })),
  };
}
