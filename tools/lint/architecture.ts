import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Rule {
  id: string;
  message: string;
  applies: (file: string) => boolean;
  pattern: RegExp;
}

const SCAN_DIRS = ['features', 'components', 'support', 'src'];
const MAX_STEP_FILE_LINES = 300;
const CORE_FILE = /^src\/core\//;

const RULES: Rule[] = [
  {
    id: 'no-wait-for-timeout',
    message:
      'waitForTimeout is not allowed; wait for a condition through UIAction or UIAssert',
    applies: () => true,
    pattern: /\bwaitForTimeout\b/,
  },
  {
    id: 'no-raw-timeout',
    message:
      'No raw timeout numbers; use env.timeout or the defaults in src/core',
    applies: (file) => !CORE_FILE.test(file) && file !== 'src/config/env.ts',
    pattern:
      /\bconst [A-Z_]*TIMEOUT[A-Z_]*\s*=\s*[\d_]+|\btimeout\s*[:=]\s*[\d_]+/,
  },
  {
    id: 'no-expect-in-ui-layer',
    message: 'expect() does not belong here; assert through UIAssert',
    applies: (file) => /^(features|components)\//.test(file),
    pattern: /\bexpect\(|['"]@playwright\/test['"]/,
  },
  {
    id: 'selector-only-in-locators',
    message: 'Selectors belong in the <name>.locators.ts file',
    applies: (file) => /\.(page|steps|component)\.ts$/.test(file),
    pattern: /\.(locator|frameLocator|getBy[A-Z]\w*|\$\$?)\(/,
  },
  {
    id: 'thin-steps',
    message: 'Steps call a page object, not src/core or Playwright directly',
    applies: (file) => file.endsWith('.steps.ts'),
    pattern: /from ['"](playwright|[./]+src\/core\/[^'"]+)['"]/,
  },
];

export function violationsIn(file: string, source: string): string[] {
  const rules = RULES.filter((rule) => rule.applies(file));
  const lines = source.split('\n');
  const found = lines.flatMap((line, index) =>
    rules
      .filter((rule) => rule.pattern.test(line))
      .map((rule) => `${file}:${index + 1}  ${rule.id}  ${rule.message}`),
  );
  if (file.endsWith('.steps.ts') && lines.length > MAX_STEP_FILE_LINES)
    found.push(
      `${file}  steps-max-lines  ${lines.length} lines, the limit is ${MAX_STEP_FILE_LINES}; split the steps or move logic to the page object`,
    );
  return found;
}

export function architectureViolations(root: string): string[] {
  return SCAN_DIRS.flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /(?<!\.test)\.ts$/.test(entry.name))
      .map((entry) => relative(root, join(entry.parentPath, entry.name)))
      .map((file) => file.replaceAll('\\', '/')),
  ).flatMap((file) =>
    violationsIn(file, readFileSync(join(root, file), 'utf8')),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const violations = architectureViolations(
    fileURLToPath(new URL('../../', import.meta.url)),
  );
  if (violations.length) {
    console.error(violations.join('\n'));
    console.error(`\n${violations.length} architecture violations`);
    process.exitCode = 1;
  } else console.log('Architecture OK');
}
