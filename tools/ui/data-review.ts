import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  DATA_SETS,
  dataPath,
  type DataSet,
} from '../../test-data/data-files.ts';
import type { Plan } from './catalog.ts';

export type DataValue = string | number | boolean;
export type DataKind = 'string' | 'number' | 'boolean';
export type DataSource = 'workspace' | 'profile' | 'run';

/** Changed values per data set, keyed by JSON Pointer: `/student/firstName`. */
export type DataOverrides = Partial<Record<DataSet, Record<string, DataValue>>>;

export interface DataField {
  path: string;
  section: string;
  label: string;
  kind: DataKind;
  original: DataValue;
  value: DataValue;
  source: DataSource;
  readOnly?: boolean;
}

export interface DataSetReview {
  name: DataSet;
  available: boolean;
  fields: DataField[];
}

export interface DataReview {
  sets: DataSetReview[];
  ignoredProfile: number;
}

export interface RedactedDataReview {
  sets: {
    name: DataSet;
    used: number;
    changed: { path: string; source: DataSource }[];
  }[];
  ignoredProfile: number;
}

export interface DataFiles {
  fingerprint: [DataSet, string, string][];
  modified: Partial<Record<DataSet, string>>;
}

const STRING_LIMIT = 200;
const MAX_PATH = 200;
const MAX_ENTRIES = 500;
const CONTROL_CHARACTER = /[\p{Cc}\p{Cf}]/u;

// These name a form field or a file on disk. A run fails on a wrong value.
const LOCKED = new Set(['field', 'picture']);

const NOT_USED =
  'These test data fields are not used by the selected tests. Clear the changed fields or change the selected tests.';
const UNAVAILABLE =
  'The test data file could not be read. Check that it is valid JSON.';
const INVALID = 'Check the test data values and try again.';

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function kindOf(value: unknown): DataKind | undefined {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  return undefined;
}

const pointer = (parts: string[]): string =>
  parts
    .map((part) => `/${part.replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('');

const parts = (path: string): string[] =>
  path
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));

function leaves(value: unknown, prefix: string[] = []): string[][] {
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([key, item]) =>
      leaves(item, [...prefix, key]),
    );
  return prefix.length && kindOf(value) ? [prefix] : [];
}

function valueAt(data: unknown, path: string[]): unknown {
  let current = data;
  for (const part of path) {
    if (
      !current ||
      typeof current !== 'object' ||
      !Object.hasOwn(current, part)
    )
      return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function setAt(data: unknown, path: string[], value: DataValue): void {
  const parent = valueAt(data, path.slice(0, -1)) as Record<string, unknown>;
  parent[path.at(-1)!] = value;
}

function humanize(name: string): string {
  if (/^\d+$/.test(name)) return `#${Number(name) + 1}`;
  if (/[\s_]/.test(name)) return name;
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function checkValue(original: DataValue, value: unknown): string | undefined {
  const kind = kindOf(original);
  if (kind === 'number')
    return kindOf(value) === 'number' ? undefined : 'Enter a number.';
  if (kind === 'boolean')
    return typeof value === 'boolean' ? undefined : 'Choose true or false.';
  if (typeof value !== 'string') return 'Enter text.';
  if (CONTROL_CHARACTER.test(value) || value.length > STRING_LIMIT)
    return `Enter text without control characters, up to ${STRING_LIMIT} characters.`;
  return undefined;
}

export function parseDataOverrides(input: unknown): DataOverrides {
  if (input === undefined) return {};
  if (!isObject(input)) throw new Error(INVALID);
  const result: DataOverrides = {};
  let count = 0;
  for (const [name, entries] of Object.entries(input)) {
    if (!DATA_SETS.some((item) => item === name) || !isObject(entries))
      throw new Error(INVALID);
    const clean: Record<string, DataValue> = {};
    for (const [path, value] of Object.entries(entries)) {
      if (
        path.length > MAX_PATH ||
        !path.startsWith('/') ||
        parts(path).includes('__proto__') ||
        !kindOf(value) ||
        ++count > MAX_ENTRIES
      )
        throw new Error(INVALID);
      clean[path] = value as DataValue;
    }
    if (Object.keys(clean).length) result[name as DataSet] = clean;
  }
  return result;
}

export function mergeData(
  base: DataOverrides | undefined,
  changes: DataOverrides | undefined,
): DataOverrides {
  const result: DataOverrides = {};
  for (const source of [base, changes])
    for (const name of DATA_SETS)
      if (source?.[name]) result[name] = { ...result[name], ...source[name] };
  return result;
}

export function removeData(
  data: DataOverrides | undefined,
  name: DataSet,
  path: string,
): DataOverrides {
  const result = mergeData(data, undefined);
  const entries = result[name];
  if (entries) {
    delete entries[path];
    if (!Object.keys(entries).length) delete result[name];
  }
  return result;
}

export function hasData(data: DataOverrides | undefined): boolean {
  return DATA_SETS.some((name) => Object.keys(data?.[name] ?? {}).length > 0);
}

function readDataSet(root: string, env: NodeJS.ProcessEnv, name: DataSet) {
  try {
    const text = readFileSync(resolve(root, dataPath(name, env)), 'utf8');
    const data: unknown = JSON.parse(text);
    return isObject(data) ? { text, data } : undefined;
  } catch {
    return undefined;
  }
}

export function validateWorkspaceData(
  root: string,
  env: NodeJS.ProcessEnv,
  data: DataOverrides,
): void {
  for (const name of DATA_SETS) {
    const entries = Object.entries(data[name] ?? {});
    if (!entries.length) continue;
    const file = readDataSet(root, env, name);
    if (!file) throw new Error(UNAVAILABLE);
    for (const [path, value] of entries) {
      const original = valueAt(file.data, parts(path));
      if (!kindOf(original) || LOCKED.has(parts(path).at(-1)!))
        throw new Error('These fields are no longer in the test data file.');
      const message = checkValue(original as DataValue, value);
      if (message) throw new Error(message);
    }
  }
}

export function dataSetsFor(plan: Pick<Plan, 'cases'>): Set<DataSet> {
  return new Set(
    DATA_SETS.filter((name) =>
      plan.cases.some((item) => item.file.startsWith(`features/${name}/`)),
    ),
  );
}

export function prepareDataReview(
  root: string,
  env: NodeJS.ProcessEnv,
  plan: Plan,
  profile: DataOverrides | undefined,
  draft: DataOverrides,
): { review: DataReview; files: DataFiles } {
  const used = dataSetsFor(plan);
  const review: DataReview = { sets: [], ignoredProfile: 0 };
  const files: DataFiles = { fingerprint: [], modified: {} };

  for (const name of DATA_SETS) {
    const saved = Object.entries(profile?.[name] ?? {});
    const changes = Object.entries(draft[name] ?? {});
    if (!used.has(name)) {
      if (changes.length) throw new Error(NOT_USED);
      review.ignoredProfile += saved.length;
      continue;
    }
    const file = readDataSet(root, env, name);
    if (!file) {
      if (changes.length) throw new Error(UNAVAILABLE);
      review.ignoredProfile += saved.length;
      review.sets.push({ name, available: false, fields: [] });
      files.fingerprint.push([name, '', '']);
      continue;
    }

    const fields = leaves(file.data).map((path): DataField => {
      const value = valueAt(file.data, path) as DataValue;
      return {
        path: pointer(path),
        section: path.slice(0, -1).map(humanize).join(' · '),
        label: humanize(path.at(-1)!),
        kind: kindOf(value)!,
        original: value,
        value,
        source: 'workspace',
        ...(LOCKED.has(path.at(-1)!) ? { readOnly: true } : {}),
      };
    });
    const editable = new Map(
      fields.flatMap((field) => (field.readOnly ? [] : [[field.path, field]])),
    );
    for (const [path, value] of saved) {
      const field = editable.get(path);
      if (!field || checkValue(field.original, value)) review.ignoredProfile++;
      else Object.assign(field, { value, source: 'profile' });
    }
    for (const [path, value] of changes) {
      const field = editable.get(path);
      if (!field) throw new Error(NOT_USED);
      const message = checkValue(field.original, value);
      if (message) throw new Error(message);
      Object.assign(field, { value, source: 'run' });
    }

    const changed = fields.filter((field) => field.source !== 'workspace');
    if (changed.length) {
      const copy = structuredClone(file.data);
      for (const field of changed) setAt(copy, parts(field.path), field.value);
      files.modified[name] = JSON.stringify(copy);
    }
    files.fingerprint.push([name, file.text, files.modified[name] ?? '']);
    review.sets.push({ name, available: true, fields });
  }
  return { review, files };
}

/** Leaves the values out, because run summaries stay in the reports folder. */
export function redactDataReview(review: DataReview): RedactedDataReview {
  return {
    ignoredProfile: review.ignoredProfile,
    sets: review.sets.map(({ name, fields }) => ({
      name,
      used: fields.length,
      changed: fields
        .filter((field) => field.source !== 'workspace')
        .map(({ path, source }) => ({ path, source })),
    })),
  };
}
