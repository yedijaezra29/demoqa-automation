import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Case, Catalog } from './catalog.ts';

export const SUITES_FILE = 'test-suites.json';

interface Entry {
  feature: string;
  name: string;
  tag?: string;
}

export interface Suite {
  id: string;
  name: string;
  ids: string[];
  missing: Entry[];
}

function isEntry(value: unknown): value is Entry {
  const entry = value as Entry;
  return (
    !!entry &&
    typeof entry.feature === 'string' &&
    typeof entry.name === 'string' &&
    (entry.tag === undefined || typeof entry.tag === 'string')
  );
}

export class SuiteStore {
  private readonly file: string;

  constructor(
    root: string,
    private readonly source: () => Catalog,
  ) {
    this.file = join(root, SUITES_FILE);
  }

  read(): Suite[] {
    const cases = this.source().cases;
    return this.entries().map(({ name, entries }) => {
      const ids: string[] = [];
      const missing: Entry[] = [];
      for (const entry of entries) {
        const found = cases.find(
          (item) =>
            item.file === entry.feature &&
            item.name === entry.name &&
            (!entry.tag || item.tags.includes(entry.tag)),
        );
        if (found) ids.push(found.id);
        else missing.push(entry);
      }
      return { id: name, name, ids: [...new Set(ids)], missing };
    });
  }

  save(input: { id?: string; name: string; ids: string[] }): Suite {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 100) {
      throw new Error('Enter a suite name of up to 100 characters.');
    }
    if (
      !Array.isArray(input.ids) ||
      !input.ids.length ||
      input.ids.some((id) => typeof id !== 'string')
    ) {
      throw new Error('A suite needs at least one test case.');
    }
    const suites = this.entries();
    if (input.id && !suites.some((item) => item.name === input.id))
      throw new Error('Suite not found.');
    if (suites.some((item) => item.name === name && item.name !== input.id))
      throw new Error('That suite name is already taken.');
    const byId = new Map(this.source().cases.map((item) => [item.id, item]));
    const entries = [...new Set(input.ids)].map((id) => {
      const item = byId.get(id);
      if (!item)
        throw new Error(`Test case not found: ${id}. Reload the catalog.`);
      return this.entry(item);
    });
    const index = suites.findIndex((item) => item.name === input.id);
    const next = { name, entries };
    if (index >= 0) suites[index] = next;
    else suites.push(next);
    this.write(suites);
    return this.read().find((item) => item.name === name)!;
  }

  remove(id: string): void {
    const suites = this.entries();
    if (!suites.some((item) => item.name === id))
      throw new Error('Suite not found.');
    this.write(suites.filter((item) => item.name !== id));
  }

  private entry(item: Case): Entry {
    return {
      feature: item.file,
      name: item.name,
      ...(item.code ? { tag: `@${item.code}` } : {}),
    };
  }

  private entries(): { name: string; entries: Entry[] }[] {
    if (!existsSync(this.file)) return [];
    const value = JSON.parse(readFileSync(this.file, 'utf8')) as {
      suites?: unknown;
    };
    if (
      !Array.isArray(value?.suites) ||
      value.suites.some(
        (suite: { name?: unknown; entries?: unknown }) =>
          !suite ||
          typeof suite.name !== 'string' ||
          !Array.isArray(suite.entries) ||
          !suite.entries.every(isEntry),
      )
    )
      throw new Error(`The suite file is not valid. Check ${SUITES_FILE}.`);
    return (value.suites as { name: string; entries: Entry[] }[]).map(
      (suite) => ({
        name: suite.name,
        entries: suite.entries.map(({ feature, name, tag }) => ({
          feature,
          name,
          ...(tag ? { tag } : {}),
        })),
      }),
    );
  }

  private write(suites: { name: string; entries: Entry[] }[]): void {
    const temp = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify({ suites }, null, 2) + '\n');
    renameSync(temp, this.file);
  }
}
