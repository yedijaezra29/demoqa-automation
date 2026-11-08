import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
  compile,
} from '@cucumber/gherkin';
import { IdGenerator, type GherkinDocument } from '@cucumber/messages';

export interface Case {
  id: string;
  file: string;
  line: number;
  name: string;
  code: string;
  tags: string[];
  steps: string[];
}

export interface Catalog {
  cases: Case[];
}

export interface Plan {
  requested: string[];
  cases: Case[];
}

const TC_TAG = /^@[A-Z][A-Z0-9]*-\d+(_\d+)?$/;

export function testCaseCode(tags: string[]): string | undefined {
  return tags.find((tag) => TC_TAG.test(tag))?.slice(1);
}

export function nodeLines(
  document: GherkinDocument,
): Map<string, { line: number }> {
  const lines = new Map<string, { line: number }>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (typeof node.id === 'string' && node.location)
      lines.set(node.id, { line: (node.location as { line: number }).line });
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  };
  visit(document.feature);
  return lines;
}

export function featureFiles(root: string): string[] {
  return readdirSync(join(root, 'features'), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.feature'))
    .map((entry) =>
      relative(root, join(entry.parentPath, entry.name)).split('\\').join('/'),
    )
    .sort();
}

export function catalog(root: string): Catalog {
  const cases: Case[] = [];
  for (const file of featureFiles(root)) {
    const newId = IdGenerator.incrementing();
    const document = new Parser(
      new AstBuilder(newId),
      new GherkinClassicTokenMatcher(),
    ).parse(readFileSync(join(root, file), 'utf8'));
    const lines = nodeLines(document);
    for (const pickle of compile(document, file, newId)) {
      const line = lines.get(pickle.astNodeIds.at(-1) ?? '')?.line ?? 0;
      const tags = pickle.tags.map((tag) => tag.name);
      cases.push({
        id: `${file}:${line}`,
        file,
        line,
        name: pickle.name,
        code: testCaseCode(tags) ?? '',
        tags,
        steps: pickle.steps.map((step) => step.text),
      });
    }
  }
  return { cases };
}

export function planRun(source: Catalog, ids: unknown): Plan {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((id) => typeof id !== 'string')
  ) {
    throw new Error('Select at least one test case.');
  }
  const requested = [...new Set(ids as string[])];
  const byId = new Map(source.cases.map((item) => [item.id, item]));
  const cases = requested.map((id) => {
    const item = byId.get(id);
    if (!item)
      throw new Error(`Test case not found: ${id}. Reload the catalog.`);
    return item;
  });
  return { requested, cases };
}
