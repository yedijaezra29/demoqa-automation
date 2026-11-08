import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import { reasons } from '../report/failure-message.ts';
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

export function diagnosticState(root: string, state: RunState) {
  return {
    ...state,
    logLinks: messageLinks(root, state.log),
    cases: state.cases.map((item) => ({
      ...item,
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
        const info = state.plan?.cases.find((entry) => entry.id === item.id);
        return info && sourceLink(root, info.file, info.line);
      })(),
    })),
  };
}
