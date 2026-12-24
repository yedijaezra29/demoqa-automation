import type { Page } from 'playwright';

export interface TextWarning {
  element: string;
  expected: string;
  actual: string;
}

const PUNCTUATION = /[.,!?:;'"“”‘’]/g;

export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(PUNCTUATION, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const warnings = new WeakMap<Page, TextWarning[]>();

export function recordTextWarning(page: Page, warning: TextWarning): void {
  const list = warnings.get(page) ?? [];
  list.push(warning);
  warnings.set(page, list);
}

export function takeTextWarnings(page: Page): TextWarning[] {
  const list = warnings.get(page) ?? [];
  warnings.delete(page);
  return list;
}

export function findNormalizedMatch(
  areaText: string,
  expected: string,
): string | undefined {
  const target = normalizeText(expected);
  if (!target) return undefined;
  const line = areaText
    .split(/\r?\n/)
    .find((candidate) => normalizeText(candidate) === target);
  if (line !== undefined) return line.trim();
  if (normalizeText(areaText) === target) {
    return areaText.replace(/\s+/g, ' ').trim();
  }
  return undefined;
}
