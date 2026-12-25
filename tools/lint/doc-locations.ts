import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type ReadSource = (file: string) => string;

interface Location {
  /** Matches the output line that shows this location. */
  shown: RegExp;
  file: string;
  /** Source text that starts exactly where the location points. */
  anchor: string;
}

interface Snippet {
  file: string;
  from: string;
  to: string;
  hit: string;
  edit?: [string, string];
}

export const DOC_FILES = ['README.md', 'docs/index.html'];

const FEATURE = 'features/practice-form/practice-form.feature';
const STEPS = 'features/practice-form/practice-form.steps.ts';
const PAGE = 'features/practice-form/practice-form.page.ts';
const DATA = 'test-data/practice-form.json';
const HOOKS = 'support/hooks.ts';
const ASSERT = 'src/core/UIAssert.ts';

const POPUP_SENTENCE = 'Then the confirmation popup shows all the student data';
const POPUP_STEP =
  "Then(\n  'the confirmation popup shows all the student data'";
const POPUP_CHECK =
  'await UIAssert.text(\n        this.locators.confirmationValue(label)';
const SCENARIO = 'Scenario: Fill in every field and submit';

const LOCATIONS: Location[] = [
  { shown: /1\) Scenario:/, file: FEATURE, anchor: SCENARIO },
  { shown: /^\s*Scenario:/, file: FEATURE, anchor: POPUP_SENTENCE },
  { shown: /^\s*features\//, file: FEATURE, anchor: SCENARIO },
  { shown: /Before/, file: HOOKS, anchor: "Before(\n  { name: 'Open browser'" },
  {
    shown: /After/,
    file: HOOKS,
    anchor: "After(\n  { name: 'Close browser'",
  },
  {
    shown: /Given the user opens/,
    file: STEPS,
    anchor: "Given(\n  'the user opens the Student Registration Form page'",
  },
  {
    shown: /When the user fills in every field/,
    file: STEPS,
    anchor: "When(\n  'the user fills in every field with the student data'",
  },
  {
    shown: /And the user clicks Submit/,
    file: STEPS,
    anchor: "When('the user clicks Submit'",
  },
  {
    shown: /Then the confirmation popup|^\s*Step:/,
    file: STEPS,
    anchor: POPUP_STEP,
  },
  {
    shown: /at async TestWorld/,
    file: STEPS,
    anchor:
      'await practiceFormPage(this).verifyConfirmation(\n      testData.practiceForm().confirmation',
  },
  {
    shown: /verifyConfirmation|^\s*Code:/,
    file: PAGE,
    anchor: POPUP_CHECK,
  },
  {
    shown: /at UIAssert\.poll/,
    file: ASSERT,
    anchor: 'new Error(\n      `${errorMessage} | last attempt:',
  },
  {
    shown: /at async UIAssert\.text/,
    file: ASSERT,
    anchor:
      "await UIAssert.poll(\n      async () => {\n        const actualText = (await locator.textContent())?.trim() ?? '';\n\n        if (actualText !== expectedText)",
  },
];

const SNIPPETS: Record<string, Snippet> = {
  scenario: {
    file: FEATURE,
    from: '  Background:',
    to: POPUP_SENTENCE,
    hit: POPUP_SENTENCE,
  },
  step: { file: STEPS, from: POPUP_STEP, to: '\n);', hit: POPUP_STEP },
  code: {
    file: PAGE,
    from: '  async verifyConfirmation(',
    to: '\n  }\n',
    hit: POPUP_CHECK,
  },
  data: {
    file: DATA,
    from: '  "confirmation": {',
    to: '"Hobbies"',
    hit: '"Gender": "Male",\n    "Mobile": "0812345678",\n    "Date of Birth"',
    edit: ['"Gender": "Male"', '"Gender": "Female"'],
  },
};

const CITATION =
  /((?:features|support|src|test-data)\/[\w./-]+\.(?:ts|feature|json)):\d+(:\d+)?/g;

function offsetOf(source: string, file: string, anchor: string): number {
  const offset = source.indexOf(anchor);
  if (offset < 0 || source.indexOf(anchor, offset + 1) >= 0)
    throw new Error(
      `${file}: expected exactly one match for ${JSON.stringify(anchor)}. Update the anchor in tools/lint/doc-locations.ts, then compare the page with a real FORM-01 failure.`,
    );
  return offset;
}

const lineAt = (source: string, offset: number): number =>
  source.slice(0, offset).split('\n').length;

function position(
  read: ReadSource,
  file: string,
  anchor: string,
): { line: number; column: number } {
  const source = read(file);
  const offset = offsetOf(source, file, anchor);
  return {
    line: lineAt(source, offset),
    column: offset - source.lastIndexOf('\n', offset - 1),
  };
}

function syncCitations(text: string, doc: string, read: ReadSource): string {
  return text
    .split('\n')
    .map((line, index) =>
      line.replace(CITATION, (_match, file: string, column?: string) => {
        const plain = line.replace(/<[^>]+>/g, '');
        const location = LOCATIONS.find(
          (item) => item.file === file && item.shown.test(plain),
        );
        if (!location)
          throw new Error(
            `${doc}:${index + 1} shows a location in ${file} that has no entry in tools/lint/doc-locations.ts`,
          );
        const found = position(read, file, location.anchor);
        return `${file}:${found.line}${column ? `:${found.column}` : ''}`;
      }),
    )
    .join('\n');
}

function replaceOnce(
  text: string,
  pattern: RegExp,
  replacement: (...groups: string[]) => string,
): string {
  if (!pattern.test(text))
    throw new Error(`docs/index.html has no match for ${pattern}`);
  return text.replace(pattern, (_match, ...groups) => replacement(...groups));
}

function syncSnippets(html: string, read: ReadSource): string {
  let synced = html;
  for (const [key, { file, from, to, hit, edit }] of Object.entries(SNIPPETS)) {
    const source = read(file);
    const start = offsetOf(source, file, from);
    const end = source.indexOf(to, start);
    if (end < 0)
      throw new Error(`${file}: no ${JSON.stringify(to)} after ${from}`);
    const lastLine = lineAt(source, end + to.trimEnd().length);
    const startLine = lineAt(source, start);
    const hitLine = position(read, file, hit).line;
    const lines = source
      .split('\n')
      .slice(startLine - 1, lastLine)
      .map((line) => (edit ? line.replace(...edit) : line))
      .map((line) => `        ${JSON.stringify(line)}`)
      .join(',\n');

    synced = replaceOnce(
      synced,
      new RegExp(
        `(\\n    ${key}: \\{\\n      file: '[^']+', )hit: \\d+, start: \\d+,\\n      lines: \\[\\n[\\s\\S]*?\\n      \\]`,
      ),
      (head) =>
        `${head}hit: ${hitLine}, start: ${startLine},\n      lines: [\n${lines}\n      ]`,
    );
    synced = replaceOnce(
      synced,
      new RegExp(`(data-key="${key}">\\w+<small>[\\w.]+):\\d+(?=</small>)`),
      (head) => `${head}:${hitLine}`,
    );
    if (key === 'scenario')
      synced = replaceOnce(
        synced,
        /(<span id="code-line">line )\d+/,
        (head) => `${head}${hitLine}`,
      );
  }
  return synced;
}

/** Returns the page with every source location and code snippet taken from the current files. */
export function syncDoc(doc: string, text: string, read: ReadSource): string {
  const synced = syncCitations(text, doc, read);
  return doc.endsWith('.html') ? syncSnippets(synced, read) : synced;
}

export function staleLines(before: string, after: string): string[] {
  const current = after.split('\n');
  return before
    .split('\n')
    .flatMap((line, index) =>
      line === current[index]
        ? []
        : [`${index + 1}  ${line.replace(/<[^>]+>/g, '').trim()}`],
    );
}

function run(root: string, write: boolean): void {
  const read: ReadSource = (file) => readFileSync(join(root, file), 'utf8');
  const stale = DOC_FILES.flatMap((doc) => {
    const before = read(doc);
    const after = syncDoc(doc, before, read);
    if (write && after !== before) writeFileSync(join(root, doc), after);
    return staleLines(before, after).map((line) => `${doc}:${line}`);
  });

  if (!stale.length) console.log('Doc locations OK');
  else if (write) console.log(`Updated:\n${stale.join('\n')}`);
  else {
    console.error(stale.join('\n'));
    console.error(
      '\nThese lines no longer match the source. Run: npm run docs:sync',
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    run(
      fileURLToPath(new URL('../../', import.meta.url)),
      process.argv.includes('--write'),
    );
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
