const MATCHER_PHRASE: Record<string, string> = {
  toHaveText: 'Text does not match',
  toContainText: 'Text does not contain the expected value',
  toHaveValue: 'Field value does not match',
  toHaveCount: 'Element count does not match',
  toHaveCSS: 'CSS value does not match',
  toHaveClass: 'Element class does not match',
  toHaveAttribute: 'Element attribute does not match',
  toHaveURL: 'Page URL does not match',
  toBeVisible: 'Element is not visible',
  toBeHidden: 'Element is still visible, it should be hidden',
  toBeEnabled: 'Element is disabled, it should be enabled',
  toBeDisabled: 'Element is still enabled, it should be disabled',
  toBeChecked: 'Element is not checked',
  toMatchObject: 'Value does not match',
  toEqual: 'Value does not match',
  toBe: 'Value does not match',
  toBeGreaterThan: 'Value is lower than expected',
};

const ACTION_NAME: Record<string, string> = {
  click: 'click',
  dblclick: 'double-click',
  fill: 'fill',
  pressSequentially: 'type into',
  press: 'press a key in',
  selectOption: 'select an option in',
  setInputFiles: 'upload a file to',
  dragTo: 'drag',
  hover: 'hover over',
  check: 'check',
  textContent: 'read the text of',
  boundingBox: 'measure',
  goto: 'open the page',
};

const WAIT_STATE: Record<string, string> = {
  visible: 'Element did not appear',
  hidden: 'Element is still visible',
  attached: 'Element is not on the page',
  detached: 'Element is still on the page',
};

const LOCATOR_KIND: Record<string, string> = {
  Text: 'text',
  Label: 'label',
  Placeholder: 'placeholder',
  TestId: 'test id',
};

const UI_ASSERT_PHRASE: [RegExp, string][] = [
  [/ should display [["]/, 'Text does not match'],
  [/ should contain text "/, 'Text does not contain the expected value'],
  [/ should not contain "/, 'Text contains a value it should not'],
  [/ should have value "/, 'Field value does not match'],
  [/ should match \//, 'Value does not match the expected format'],
  [/ should have \d+ element\(s\)$/, 'Element count does not match'],
  [/ should have CSS /, 'CSS value does not match'],
  [/ should have class "/, 'Element class does not match'],
  [/ should not have class "/, 'Element still has a class it should not have'],
  [/ should have [\w-]+="/, 'Element attribute does not match'],
  [/ should be \d+ × \d+ px$/, 'Element size does not match'],
  [/ should be visible$/, 'Element is not visible'],
  [/ should be hidden$/, 'Element is still visible, it should be hidden'],
  [/ should be attached to the DOM$/, 'Element is not on the page'],
  [/ should be detached from the DOM$/, 'Element is still on the page'],
  [/ should be enabled$/, 'Element is disabled, it should be enabled'],
  [/ should be disabled$/, 'Element is still enabled, it should be disabled'],
  [/ should be checked$/, 'Element is not checked'],
  [/ should be unchecked$/, 'Element is still checked'],
  [/^URL pathname should end with /, 'Page URL does not match'],
];

// Format from src/core/UIAssert.ts: "<what should hold> | last attempt: <detail> | attempts: ...".
const UI_ASSERT_END =
  / \| attempts: \d+, elapsed: \d+ms, timeout: \d+ms(?: \| locator: [^\n]*)?(?=\n|$)/g;
const UI_ASSERT = /^(.*?) \| last attempt: ([\s\S]*)$/;

// Format from src/core/APIAction.ts and APIAssert.ts: "<reason> | endpoint: <method path> | status: ...".
const API_FAILURE =
  /^((?:Request|Response) .+?) \| endpoint: (\S+ \S+)(?: \| status: (.+?)(?: \| field: (.+?))? \| expected: (.*) \| received: (.*?) \| response: (.*))?$/;

const MAX_VALUE_LENGTH = 160;
const MAX_REASON_LENGTH = 300;

export function reasons(message: string | undefined): string[] {
  if (!message) {
    return ['Failed without an error message'];
  }

  const body = stripAnsi(message)
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => !/^\s+at |^\s*(Caused by:|\[cause\])/.test(line));
  const head = (body[0] ?? '')
    .replace(/^\s*(Error|AssertionError(?: \[\w+\])?|TimeoutError):\s*/, '')
    .trim();

  const specialized =
    apiReasons(head) ??
    expectReasons(head, body) ??
    assertReasons(head, body) ??
    timeoutReasons(head, body);
  if (specialized) return specialized;

  const parts = [head, ...body.slice(1)].join('\n').split(UI_ASSERT_END);
  const summaries = parts
    .flatMap((part) =>
      parts.length === 1 ? part.split(/; (?=[^\n;]+ should )/) : [part],
    )
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const assertion = uiAssertReasons(part);
      if (assertion) return assertion;
      const lines = part.split('\n');
      const checks = lines.flatMap((line) => uiAssertReasons(line) ?? []);
      return checks.length ? checks : claims(lines[0]);
    });
  return summaries.length ? summaries : ['Failed without an error message'];
}

function apiReasons(head: string): string[] | undefined {
  const match = API_FAILURE.exec(head);
  if (!match) return undefined;
  const [, reason, endpoint, status, field, expected, received, response] =
    match;
  const lines: [string, string | undefined][] = [
    ['Expected', expected],
    ['Actual', received],
    ['Field', field],
    ['Endpoint', endpoint],
    ['Status', status],
    ['Response', response === received ? undefined : response],
  ];
  return [
    reason,
    ...lines.flatMap(([label, value]) =>
      value === undefined ? [] : [`${label}: ${shorten(value)}`],
    ),
  ];
}

function uiAssertReasons(message: string): string[] | undefined {
  const match = UI_ASSERT.exec(message);
  if (!match && message.includes('\n')) return undefined;
  const claim = match?.[1] ?? message;
  const detail = match?.[2] ?? '';
  const mapped = UI_ASSERT_PHRASE.find(([pattern]) => pattern.test(claim))?.[1];
  if (!match && !mapped) return undefined;
  if (!mapped && !claim.includes(' should ')) return claims(claim);
  const phrase = mapped ?? shorten(claim);
  const element = claim.startsWith('URL ')
    ? undefined
    : claim.split(' should ')[0];
  const found: string[] = [];

  if (/Timeout \d+ms exceeded|element\(s\) not found/.test(detail)) {
    found.push(`${phrase}, element not found on the page`);
  } else {
    found.push(phrase);
    const values =
      /^Expected (?:text to contain |pathname to end with )?([\s\S]+?), received ([\s\S]+)$/.exec(
        detail,
      );
    if (values) {
      for (const [want, got] of valuePairs(values[1], values[2])) {
        found.push(`Expected: ${shorten(want)}`, `Actual: ${shorten(got)}`);
      }
    }
  }

  if (element) {
    found.push(`Element: ${element}`);
  }
  return found;
}

// For UIAssert.texts, show only the cells that differ instead of the whole row.
function valuePairs(want: string, got: string): [string, string][] {
  const expected = parseList(want);
  const received = parseList(got);
  if (!expected || !received) {
    return [[want, got]];
  }

  const pairs: [string, string][] = [];
  for (
    let index = 0;
    index < Math.max(expected.length, received.length);
    index++
  ) {
    if (expected[index] !== received[index]) {
      pairs.push([
        quote(expected[index]) ?? '(missing)',
        quote(received[index]) ?? '(missing)',
      ]);
    }
  }
  return pairs.length ? pairs : [[want, got]];
}

function parseList(text: string): string[] | undefined {
  if (!text.startsWith('[')) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.map(String) : undefined;
  } catch {
    return undefined;
  }
}

function quote(value: string | undefined): string | undefined {
  return value === undefined ? undefined : JSON.stringify(value);
}

function expectReasons(head: string, body: string[]): string[] | undefined {
  const match = /^expect\((\w+)\)\.(\w+)\(.*?\)(?: failed)?$/.exec(head);
  if (!match) {
    return undefined;
  }

  const phrase = MATCHER_PHRASE[match[2]] ?? `Check ${match[2]} did not pass`;
  const locator = field(body, 'Locator');
  const expected =
    field(body, 'Expected') ??
    field(body, 'Expected substring') ??
    field(body, 'Expected pattern');
  const received = field(body, 'Received') ?? field(body, 'Received string');
  const found: string[] = [];

  if (body.some((line) => line.includes('element(s) not found'))) {
    found.push(`${phrase}, element not found on the page`);
  } else {
    found.push(phrase);
    const pairs =
      expected !== undefined && received !== undefined
        ? [[expected, received]]
        : diffPairs(body);
    for (const [want, got] of pairs) {
      found.push(`Expected: ${shorten(want)}`, `Actual: ${shorten(got)}`);
    }
  }

  if (locator) {
    found.push(`Element: ${describeLocator(locator)}`);
  }
  return found;
}

function timeoutReasons(head: string, body: string[]): string[] | undefined {
  const functionTimeout =
    /function timed out.*?within (\d+) milliseconds/i.exec(head);
  if (functionTimeout) {
    return [
      `Step took longer than ${Number(functionTimeout[1]) / 1000} seconds`,
    ];
  }

  const network = /^page\.goto: (net::\S+)/.exec(head);
  if (network) {
    return [`Page could not be opened (${network[1]})`];
  }

  const timeout = /^(?:locator|page)\.(\w+): Timeout (\d+)ms exceeded/.exec(
    head,
  );
  if (!timeout) {
    return undefined;
  }

  const seconds = Number(timeout[2]) / 1000;
  const waiting = body
    .map((line) => /- waiting for (.+)$/.exec(line.trim())?.[1])
    .find(Boolean);
  const state = waiting && / to be (\w+)$/.exec(waiting)?.[1];
  const target = waiting?.replace(/ to be \w+$/, '');
  const found =
    timeout[1] === 'waitFor'
      ? [
          `${WAIT_STATE[state || 'visible'] ?? 'Element was not ready'} after ${seconds} seconds`,
        ]
      : [
          `Could not ${ACTION_NAME[timeout[1]] ?? timeout[1]} within ${seconds} seconds`,
        ];

  if (body.some((line) => line.includes('intercepts pointer events'))) {
    found.push('Element is covered by another element, such as an ad or popup');
  }
  if (target) {
    found.push(`Element: ${describeLocator(target)}`);
  }
  return found;
}

export function describeLocator(locator: string): string {
  const readable = locator
    .replace(/\.(?=getBy|locator\(|filter\(|nth\(|first\(|last\()/g, ' › ')
    .replace(
      /getByRole\('([^']+)'(?:, \{ name: '((?:[^'\\]|\\.)*)'(?:, exact: true)? \})?\)/g,
      (_, role: string, name?: string) =>
        name === undefined ? role : `${role} "${name}"`,
    )
    .replace(
      /getBy(Text|Label|Placeholder|TestId)\('((?:[^'\\]|\\.)*)'(?:, \{ exact: true \})?\)/g,
      (_, kind: string, value: string) =>
        `${LOCATOR_KIND[kind] ?? kind} "${value}"`,
    )
    .replace(/locator\('((?:[^'\\]|\\.)*)'\)/g, '$1')
    .replace(/ › filter\(\{ has: (.+?) \}\)/g, ' containing $1')
    .replace(/ › nth\((\d+)\)/g, (_, index: string) => ` #${Number(index) + 1}`)
    .replace(/ › first\(\)/g, ' (first)')
    .replace(/ › last\(\)/g, ' (last)');

  return /getBy|filter\(|locator\(/.test(readable) ? locator : readable;
}

function field(body: string[], name: string): string | undefined {
  const prefix = `${name}:`;
  const line = body.find((candidate) => candidate.startsWith(prefix));
  return line?.slice(prefix.length).trim();
}

function diffPairs(body: string[]): [string, string][] {
  const removed: string[] = [];
  const added: string[] = [];

  for (const line of body) {
    if (/^[-+] (Expected|Received)\s+[-+] \d+$/.test(line)) {
      continue;
    }
    const minus = /^-\s{2,}(.*?),?$/.exec(line);
    const plus = /^\+\s{2,}(.*?),?$/.exec(line);
    if (minus) {
      removed.push(minus[1]);
    } else if (plus) {
      added.push(plus[1]);
    }
  }

  return Array.from(
    { length: Math.max(removed.length, added.length) },
    (_, index) => [removed[index] ?? '(missing)', added[index] ?? '(missing)'],
  );
}

function assertReasons(head: string, body: string[]): string[] | undefined {
  if (!/^Expected values to be (strictly )?(deep-)?equal/.test(head))
    return undefined;
  const lines = body.slice(1).filter((line) => /^[+-] {2,}\S/.test(line));
  return [
    'Value does not match',
    ...lines.map(
      (line) =>
        `${line.startsWith('-') ? 'Expected:' : 'Actual:'} ${shorten(line.slice(1).trim())}`,
    ),
  ];
}

function claims(text: string): string[] {
  return text
    .split('; ')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      part.length > MAX_REASON_LENGTH
        ? `${part.slice(0, MAX_REASON_LENGTH - 1)}…`
        : part,
    );
}

function shorten(text: string): string {
  return text.length > MAX_VALUE_LENGTH
    ? `${text.slice(0, MAX_VALUE_LENGTH - 1)}…`
    : text;
}

function stripAnsi(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}
