import { readFileSync } from 'node:fs';

export interface KnownDefect {
  defect?: string;
  note: string;
  match?: string;
  blocking?: boolean;
}

export interface KnownMark {
  kind: 'known' | 'new' | 'retest';
  defect?: string;
}

export function readKnownDefects(): Record<string, KnownDefect> {
  return JSON.parse(
    readFileSync(new URL('./known-defects.json', import.meta.url), 'utf8'),
  ) as Record<string, KnownDefect>;
}

export function matchesKnown(
  item: { code: string; message?: string; evidence?: string[] },
  entries: Record<string, KnownDefect>,
): boolean {
  const known = Object.hasOwn(entries, item.code)
    ? entries[item.code]
    : undefined;
  return Boolean(
    known?.match &&
    new RegExp(known.match, 'i').test(
      [item.message, ...(item.evidence ?? [])].filter(Boolean).join(' | '),
    ),
  );
}

export function knownEntry(
  item: { code: string; message?: string; evidence?: string[] },
  entries: Record<string, KnownDefect>,
  group?: string,
): KnownDefect | undefined {
  const known = Object.hasOwn(entries, item.code)
    ? entries[item.code]
    : undefined;
  if (!known) return undefined;
  return (known.match ? matchesKnown(item, entries) : group !== 'check')
    ? known
    : undefined;
}

export function knownResult(
  item: {
    code: string;
    status: string;
    message?: string;
    failedStep?: string;
    errorType?: string;
    evidence?: string[];
  },
  entries: Record<string, KnownDefect>,
  group?: string,
): KnownMark | undefined {
  const known = Object.hasOwn(entries, item.code)
    ? entries[item.code]
    : undefined;
  if (item.status === 'PASSED')
    return known ? { kind: 'retest', defect: known.defect } : undefined;
  if (
    !['FAILED', 'AMBIGUOUS', 'UNDEFINED'].includes(item.status) ||
    group === 'environment'
  )
    return undefined;
  if (knownEntry(item, entries, group))
    return { kind: 'known', defect: known?.defect };
  return group === undefined || group === 'defect'
    ? { kind: 'new' }
    : undefined;
}
