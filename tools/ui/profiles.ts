import { createHmac, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';

import { DATA_SETS, type DataSet } from '../../test-data/data-files.ts';
import type { Plan } from './catalog.ts';
import {
  hasData,
  mergeData,
  parseDataOverrides,
  prepareDataReview,
  redactDataReview,
  removeData,
  validateWorkspaceData,
  type DataOverrides,
  type DataReview,
  type RedactedDataReview,
} from './data-review.ts';

type Source = 'workspace' | 'profile' | 'run';

const BROWSERS = ['chromium', 'firefox', 'webkit'] as const;
const SCREENSHOTS = ['expected', 'true', 'false'] as const;

export interface RunSettings {
  browser: (typeof BROWSERS)[number];
  headless: boolean;
  timeout: number;
  screenshot: (typeof SCREENSHOTS)[number];
  recordVideo: boolean;
}

type SettingName = keyof RunSettings;

interface Setting<T> {
  variable: string;
  check: (value: unknown) => value is T;
  error: string;
  workspace: (value: string | undefined) => unknown;
}

const oneOf =
  <T extends string>(options: readonly T[]) =>
  (value: unknown): value is T =>
    options.some((option) => option === value);
const isBoolean = (value: unknown): value is boolean =>
  typeof value === 'boolean';

const SETTINGS: { [K in SettingName]: Setting<RunSettings[K]> } = {
  browser: {
    variable: 'BROWSER',
    check: oneOf(BROWSERS),
    error: 'Select a supported browser.',
    workspace: (value) => value ?? 'chromium',
  },
  headless: {
    variable: 'HEADLESS',
    check: isBoolean,
    error: 'Select whether to show the browser.',
    workspace: (value) => (value ?? 'true').toLowerCase() !== 'false',
  },
  timeout: {
    variable: 'DEFAULT_TIMEOUT',
    check: (value): value is number =>
      Number.isSafeInteger(value) && Number(value) > 0,
    error: 'Enter a whole timeout in milliseconds greater than zero.',
    workspace: (value) => Number(value ?? 15000),
  },
  screenshot: {
    variable: 'STEP_SCREENSHOT',
    check: oneOf(SCREENSHOTS),
    error: 'Select a screenshot mode.',
    workspace: (value) => (value ?? 'expected').toLowerCase(),
  },
  recordVideo: {
    variable: 'RECORD_VIDEO',
    check: isBoolean,
    error: 'Select whether to record video.',
    workspace: (value) => (value ?? 'false').toLowerCase() === 'true',
  },
};

const SETTING_NAMES = Object.keys(SETTINGS) as SettingName[];

export const PROFILE_FIELDS = ['data', ...SETTING_NAMES] as const;

interface Overrides extends Partial<RunSettings> {
  data?: DataOverrides;
}

interface Profile extends Overrides {
  id: string;
  name: string;
}

export interface RunReview {
  profileId: string;
  profileName: string;
  target: string;
  settings: RunSettings;
  sources: Record<SettingName, Source>;
  data: DataReview;
  revision: string;
}

export type StoredReview = Omit<RunReview, 'data'> & {
  data: RedactedDataReview;
};

export interface ReviewedInputs {
  dotenv: string;
  overrides: NodeJS.ProcessEnv;
  data: Partial<Record<DataSet, string>>;
}

export function storedReview(review: RunReview): StoredReview {
  return { ...review, data: redactDataReview(review.data) };
}

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseOverrides(input: Record<string, unknown>): Overrides {
  const result: Record<string, unknown> = {};
  for (const name of SETTING_NAMES) {
    const value = input[name];
    if (value === undefined) continue;
    if (!SETTINGS[name].check(value)) throw new Error(SETTINGS[name].error);
    result[name] = value;
  }
  const data = parseDataOverrides(input.data);
  if (hasData(data)) result.data = data;
  return result as Overrides;
}

function profileName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(value)
  )
    throw new Error('Enter a profile name up to 80 characters.');
  return value.trim();
}

function dataTarget(
  field: string,
): { name: DataSet; path: string } | undefined {
  const match = /^data:([a-z-]+):(\/.+)$/.exec(field);
  const name = DATA_SETS.find((item) => item === match?.[1]);
  return match && name ? { name, path: match[2] } : undefined;
}

function removedFields(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.some(
      (field) =>
        typeof field !== 'string' ||
        !(SETTING_NAMES.some((name) => name === field) || dataTarget(field)),
    )
  )
    throw new Error('Choose a valid setting to remove from the profile.');
  return value as string[];
}

const GONE = 'This profile is no longer available.';

export class ProfileStore {
  private readonly file: string;

  constructor(private readonly root: string) {
    this.file = join(root, '.vscode', 'demoqa-ui-profiles.json');
  }

  read(): Profile[] {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!Array.isArray(raw)) throw new Error();
      return raw.map((item: unknown) => {
        if (!object(item) || typeof item.id !== 'string' || !item.id)
          throw new Error();
        return {
          id: item.id,
          name: profileName(item.name),
          ...parseOverrides(item),
        };
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error('Could not read the local runner profiles.');
    }
  }

  change(
    input: Record<string, unknown>,
    env: NodeJS.ProcessEnv = process.env,
  ): { profiles: Profile[]; savedId?: string } {
    const profiles = this.read();
    if (input.action === 'delete') {
      const remaining = profiles.filter((item) => item.id !== input.id);
      if (remaining.length === profiles.length) throw new Error(GONE);
      this.write(remaining);
      return { profiles: remaining };
    }
    if (input.action !== 'save') throw new Error('Unknown profile action.');

    const existing = profiles.findIndex((item) => item.id === input.id);
    if (input.id !== undefined && existing < 0) throw new Error(GONE);
    const label = profileName(input.name);
    if (
      profiles.some(
        (item, index) =>
          index !== existing && item.name.toLowerCase() === label.toLowerCase(),
      )
    )
      throw new Error('A profile with this name already exists.');

    const base =
      existing >= 0
        ? profiles[existing]
        : profiles.find((item) => item.id === input.fromProfileId);
    if (input.fromProfileId !== undefined && !base) throw new Error(GONE);

    const changes = parseOverrides(input);
    const kept: Overrides = {
      ...(base ? parseOverrides({ ...base }) : {}),
      ...changes,
    };
    let data = mergeData(base?.data, changes.data);
    for (const field of removedFields(input.removeFields)) {
      const target = dataTarget(field);
      const changed = target
        ? changes.data?.[target.name]?.[target.path] !== undefined
        : field in changes;
      if (changed)
        throw new Error(
          'Choose a new value or remove the setting from the profile, not both.',
        );
      if (target) data = removeData(data, target.name, target.path);
      else delete kept[field as SettingName];
    }
    if (hasData(data)) kept.data = data;
    else delete kept.data;
    if (!Object.keys(kept).length)
      throw new Error(
        'A profile needs at least one setting. Keep a setting or delete the profile.',
      );
    if (kept.data) validateWorkspaceData(this.root, env, kept.data);

    const profile: Profile = {
      id: profiles[existing]?.id ?? randomUUID(),
      name: label,
      ...kept,
    };
    if (existing < 0) profiles.push(profile);
    else profiles[existing] = profile;
    this.write(profiles);
    return { profiles, savedId: profile.id };
  }

  private write(profiles: Profile[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(profiles, null, 2), {
        mode: 0o600,
        flag: 'wx',
      });
      renameSync(temporary, this.file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}

export function workspaceInputs(root: string): {
  dotenv: string;
  env: NodeJS.ProcessEnv;
} {
  let dotenv = '';
  try {
    dotenv = readFileSync(join(root, '.env'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Could not read .env.');
  }
  return { dotenv, env: { ...parseEnv(dotenv), ...process.env } };
}

export function prepareReview(
  root: string,
  plan: Plan,
  input: Record<string, unknown>,
  profiles: ProfileStore,
  { env, dotenv }: ReturnType<typeof workspaceInputs>,
  key: Buffer,
): { review: RunReview; inputs: ReviewedInputs } {
  const profileId = input.profileId ?? '';
  const profile = profileId
    ? profiles.read().find((item) => item.id === profileId)
    : undefined;
  if (profileId !== '' && !profile)
    throw new Error(`${GONE} Choose another profile.`);

  const draft = parseOverrides(input);
  const settings: Record<string, unknown> = {};
  const sources = {} as Record<SettingName, Source>;
  const overrides: NodeJS.ProcessEnv = {};
  for (const name of SETTING_NAMES) {
    const { variable, check, workspace } = SETTINGS[name];
    const value = draft[name] ?? profile?.[name] ?? workspace(env[variable]);
    if (!check(value))
      throw new Error(`Check ${variable} in .env: "${env[variable]}".`);
    settings[name] = value;
    sources[name] =
      draft[name] !== undefined
        ? 'run'
        : profile?.[name] !== undefined
          ? 'profile'
          : 'workspace';
    overrides[variable] = String(value);
  }

  let target: string;
  try {
    target = new URL(env.BASE_URL ?? 'https://demoqa.com').origin;
  } catch {
    throw new Error('Check BASE_URL in .env.');
  }
  const data = prepareDataReview(
    root,
    env,
    plan,
    profile?.data,
    draft.data ?? {},
  );
  const reviewed: Omit<RunReview, 'revision'> = {
    profileId: profile?.id ?? '',
    profileName: profile?.name ?? 'Default workspace',
    target,
    settings: settings as unknown as RunSettings,
    sources,
    data: data.review,
  };
  const revision = createHmac('sha256', key)
    .update(
      JSON.stringify([plan, reviewed, dotenv, env, data.files.fingerprint]),
    )
    .digest('hex');
  return {
    review: { ...reviewed, revision },
    inputs: { dotenv, overrides, data: data.files.modified },
  };
}
