import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { reasons } from './failure-message.ts';
import { type KnownDefect, knownEntry } from './known-defects.ts';

export type TriageGroup = 'defect' | 'check' | 'known' | 'environment';

export const TRIAGE_GROUPS: TriageGroup[] = [
  'defect',
  'check',
  'known',
  'environment',
];

export type TriageCategory = 'triage' | 'known' | 'environment';

export const TRIAGE_CATEGORIES: TriageCategory[] = [
  'triage',
  'known',
  'environment',
];

export const CATEGORY_OF: Record<TriageGroup, TriageCategory> = {
  defect: 'triage',
  check: 'triage',
  known: 'known',
  environment: 'environment',
};

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export type Priority = 'P0' | 'P1' | 'P2';

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

export const PRIORITIES: Priority[] = ['P0', 'P1', 'P2'];

export const DEFAULT_PRIORITY: Record<Severity, Priority> = {
  critical: 'P0',
  high: 'P0',
  medium: 'P1',
  low: 'P2',
};

export const TRIAGE_RULES_FILE = fileURLToPath(
  new URL('./triage-rules.json', import.meta.url),
);

export interface TriageItem {
  key: string;
  code: string;
  status: string;
  message?: string;
  errorType?: string;
  shot?: string;
  evidence?: string[];
}

export interface TriageRule {
  match: string;
  group: Exclude<TriageGroup, 'known'>;
  severity?: Severity;
  priority?: Priority;
  note?: string;
}

export interface TriageCause {
  id: string;
  group: TriageGroup;
  autoGroup: TriageGroup;
  title: string;
  element?: string;
  keys: string[];
  shot?: string;
  rule?: TriageRule;
  severity?: Severity;
  autoSeverity?: Severity;
  priority?: Priority;
  known?: string;
  code?: string;
}

export interface TriageResult {
  causes: TriageCause[];
  byKey: Record<string, string>;
  counts: Record<TriageGroup, { causes: number; cases: number }>;
  categories: Record<TriageCategory, number>;
}

const FAILED = ['FAILED', 'AMBIGUOUS', 'UNDEFINED'];

const ENVIRONMENT = [
  /net::ERR_|NS_ERROR_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/,
  /page\.goto: Timeout/,
  /\bHTTP\s*5\d\d\b|\b50[234]\b.*(gateway|unavailable)/i,
  /service unavailable|bad gateway|gateway timeout/i,
  /browserType\.launch|Executable doesn't exist/,
  /is not in the test data/i,
  /Request (?:got no response|failed before a response)/,
];

const DEFECT = [
  /^Text does not match/,
  /^Text does not contain the expected value/,
  /^Text contains a value it should not/,
  /^Field value does not match/,
  /^Value does not match/,
  /^Value is lower than expected/,
  /^Element count does not match/,
  /^CSS value does not match/,
  /^Element class does not match/,
  /^Element still has a class/,
  /^Element attribute does not match/,
  /^Element size does not match/,
  /^Page URL does not match/,
  /^Element is still visible, it should be hidden/,
  /^Element is disabled, it should be enabled/,
  /^Element is still enabled, it should be disabled/,
  /^Element is not checked/,
  /^Element is still checked/,
  /^Response (?:status|field|body) does not match/,
  /^Response field is missing or empty/,
];

const LOOK = [
  /^Text does not match/,
  /^Text does not contain the expected value/,
  /^Text contains a value it should not/,
  /^CSS value does not match/,
  /^Element class does not match/,
  /^Element still has a class/,
  /^Element attribute does not match/,
  /^Element size does not match/,
];

const NOT_FOUND = /element not found on the page/;

const ENVIRONMENT_CODES: [RegExp, (found: RegExpExecArray) => string][] = [
  [/\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)\b/, (found) => found[1]],
  [/net::ERR_(\w+)/, (found) => found[1]],
  [/NS_ERROR_(\w+)/, (found) => found[1]],
  [/\bHTTP\s*(5\d\d)\b/i, (found) => `HTTP ${found[1]}`],
  [/service unavailable|bad gateway|gateway timeout/i, () => 'HTTP 5xx'],
  [/page\.goto: Timeout/, () => 'timeout'],
  [/browserType\.launch|Executable doesn't exist/, () => 'browser'],
  [/is not in the test data/i, () => 'test data'],
  [/Request got no response/, () => 'timeout'],
  [/Request failed before a response/, () => 'connection'],
];

export function environmentCode(message: string | undefined) {
  const head = (message ?? '').split('\n').slice(0, 3).join('\n');
  for (const [pattern, name] of ENVIRONMENT_CODES) {
    const found = pattern.exec(head);
    if (found) return name(found);
  }
  return undefined;
}

export function autoSeverity(title: string): Severity {
  return LOOK.some((pattern) => pattern.test(title)) ? 'low' : 'medium';
}

function rate(
  cause: Pick<TriageCause, 'group' | 'title'>,
  rule?: TriageRule,
): Pick<TriageCause, 'severity' | 'autoSeverity' | 'priority'> {
  if (cause.group !== 'defect') return {};
  const automatic = autoSeverity(cause.title);
  const severity = rule?.severity ?? automatic;
  return {
    severity,
    autoSeverity: automatic,
    priority: rule?.priority ?? DEFAULT_PRIORITY[severity],
  };
}

export function normalizeCause(text: string): string {
  return text
    .replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi, '…')
    .replace(
      /(?:[\w.-]+\/)*[\w.-]+\.(feature|[cm]?[jt]s|pdf|xlsx|csv|png|jpe?g|sh)(?::\d+)*/gi,
      (_, extension: string) => `….${extension.toLowerCase()}`,
    )
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '…@…')
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, '…')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '…')
    .replace(/\d{5,}/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
}

export function describeCause(
  message: string | undefined,
  status = 'FAILED',
): { title: string; element?: string } {
  if (!message && status === 'UNDEFINED')
    return { title: 'No step definition matches this step' };
  if (!message && status === 'AMBIGUOUS')
    return { title: 'More than one step definition matches this step' };
  const found = reasons(message);
  const element = found
    .map((line) => /^(?:Element|Endpoint): (.+)$/s.exec(line)?.[1])
    .find(Boolean);
  return {
    title: normalizeCause(found[0] ?? 'Failed without an error message'),
    element: element ? normalizeCause(element) : undefined,
  };
}

export function errorTypeOf(message: string | undefined, type?: string) {
  if (type && type !== 'Error') return type;
  return /^\s*(\w+Error):/.exec(message ?? '')?.[1];
}

export function autoGroup(
  title: string,
  message: string | undefined,
): TriageGroup {
  const head = (message ?? '').split('\n').slice(0, 3).join('\n');
  if (ENVIRONMENT.some((pattern) => pattern.test(head))) return 'environment';
  if (!NOT_FOUND.test(title) && DEFECT.some((pattern) => pattern.test(title)))
    return 'defect';
  return 'check';
}

export function causeId(key: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `c${(hash >>> 0).toString(36)}`;
}

export function triage(
  items: TriageItem[],
  rules: TriageRule[] = [],
  known: Record<string, KnownDefect> = {},
): TriageResult {
  const failed = items.filter((item) => FAILED.includes(item.status));
  const causes = new Map<string, TriageCause>();
  const byKey: Record<string, string> = {};

  for (const item of failed) {
    const { title, element } = describeCause(item.message, item.status);
    const automatic = autoGroup(title, item.message);
    const entry =
      automatic === 'environment'
        ? undefined
        : knownEntry(item, known, automatic);
    const group: TriageGroup = entry ? 'known' : automatic;
    const code =
      group === 'environment' ? environmentCode(item.message) : undefined;
    const id = causeId(
      `${title}|${element ?? ''}${entry ? `|known:${entry.defect ?? item.code}` : ''}`,
    );
    let cause = causes.get(id);
    if (!cause) {
      const label = element ? `${title} · ${element}` : title;
      const rule = rules.find((entry) =>
        label.toLowerCase().includes(entry.match.toLowerCase()),
      );
      cause = {
        id,
        group: rule?.group ?? group,
        autoGroup: group,
        title,
        element,
        keys: [],
        ...(rule ? { rule } : {}),
        ...(entry?.defect ? { known: entry.defect } : {}),
        ...(code ? { code } : {}),
      };
      Object.assign(cause, rate(cause, rule));
      causes.set(id, cause);
    } else if (group === 'defect' && cause.autoGroup === 'check') {
      cause.autoGroup = 'defect';
      if (!cause.rule) {
        cause.group = 'defect';
        Object.assign(cause, rate(cause));
      }
    }
    cause.keys.push(item.key);
    cause.shot ??= item.shot;
    byKey[item.key] = id;
  }

  const ordered = [...causes.values()].sort(
    (a, b) =>
      TRIAGE_GROUPS.indexOf(a.group) - TRIAGE_GROUPS.indexOf(b.group) ||
      SEVERITIES.indexOf(a.severity!) - SEVERITIES.indexOf(b.severity!) ||
      b.keys.length - a.keys.length,
  );
  const counts = Object.fromEntries(
    TRIAGE_GROUPS.map((group) => [
      group,
      {
        causes: ordered.filter((cause) => cause.group === group).length,
        cases: ordered
          .filter((cause) => cause.group === group)
          .reduce((sum, cause) => sum + cause.keys.length, 0),
      },
    ]),
  ) as TriageResult['counts'];
  const categories = Object.fromEntries(
    TRIAGE_CATEGORIES.map((category) => [
      category,
      TRIAGE_GROUPS.filter((group) => CATEGORY_OF[group] === category).reduce(
        (sum, group) => sum + counts[group].cases,
        0,
      ),
    ]),
  ) as TriageResult['categories'];

  return { causes: ordered, byKey, counts, categories };
}

export function causeLabel(cause: Pick<TriageCause, 'title' | 'element'>) {
  return cause.element ? `${cause.title} · ${cause.element}` : cause.title;
}

export function readTriageRules(file = TRIAGE_RULES_FILE): TriageRule[] {
  if (!existsSync(file)) return [];
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as {
      rules?: unknown;
    };
    return Array.isArray(value.rules) ? value.rules.filter(isRule) : [];
  } catch {
    return [];
  }
}

export function saveTriageRule(
  input: unknown,
  file = TRIAGE_RULES_FILE,
): TriageRule[] {
  if (!isRule(input) || !input.match.trim())
    throw new Error('Pick a cause and a group first.');
  const rule: TriageRule = {
    match: input.match.trim().slice(0, 300),
    group: input.group,
    ...(input.group === 'defect' && input.severity
      ? { severity: input.severity }
      : {}),
    ...(input.group === 'defect' && input.priority
      ? { priority: input.priority }
      : {}),
    ...(typeof input.note === 'string' && input.note.trim()
      ? { note: input.note.trim().slice(0, 300) }
      : {}),
  };
  const rules = [
    ...readTriageRules(file).filter((entry) => entry.match !== rule.match),
    rule,
  ];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ rules }, null, 2)}\n`);
  return rules;
}

export function removeTriageRule(
  match: unknown,
  file = TRIAGE_RULES_FILE,
): TriageRule[] {
  const rules = readTriageRules(file).filter((entry) => entry.match !== match);
  writeFileSync(file, `${JSON.stringify({ rules }, null, 2)}\n`);
  return rules;
}

function isRule(value: unknown): value is TriageRule {
  if (!value || typeof value !== 'object') return false;
  const rule = value as Record<string, unknown>;
  return (
    typeof rule.match === 'string' &&
    ['defect', 'environment', 'check'].includes(String(rule.group)) &&
    (rule.severity === undefined ||
      SEVERITIES.includes(rule.severity as Severity)) &&
    (rule.priority === undefined ||
      PRIORITIES.includes(rule.priority as Priority))
  );
}
