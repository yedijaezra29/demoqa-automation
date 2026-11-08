import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeLocator, reasons } from './failure-message.ts';

const STACK =
  '    at TestWorld.<anonymous> (/repo/tests/steps/example.steps.ts:11:63)';

test('toHaveText with one value', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: expect(locator).toHaveText(expected) failed',
        '',
        "Locator: locator('#droppable')",
        'Expected: "Dropped!!"',
        'Received: "Dropped!"',
        'Timeout: 15000ms',
        STACK,
      ].join('\n'),
    ),
    [
      'Text does not match',
      'Expected: "Dropped!!"',
      'Actual: "Dropped!"',
      'Element: #droppable',
    ],
  );
});

test('toHaveText with an array diff', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: expect(locator).toHaveText(expected) failed',
        '',
        "Locator: getByRole('row').getByRole('cell')",
        'Timeout: 15000ms',
        '- Expected  - 1',
        '+ Received  + 1',
        '',
        '  Array [',
        '    "Cierra",',
        '-   "Vegaa",',
        '+   "Vega",',
        '  ]',
        STACK,
      ].join('\n'),
    ),
    [
      'Text does not match',
      'Expected: "Vegaa"',
      'Actual: "Vega"',
      'Element: row › cell',
    ],
  );
});

test('toHaveCount keeps the locator', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: expect(locator).toHaveCount(expected) failed',
        '',
        "Locator:  getByRole('row')",
        'Expected: 9',
        'Received: 8',
        STACK,
      ].join('\n'),
    ),
    [
      'Element count does not match',
      'Expected: 9',
      'Actual: 8',
      'Element: row',
    ],
  );
});

test('toBeVisible on a missing element', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: expect(locator).toBeVisible() failed',
        '',
        "Locator: getByRole('button', { name: 'Save' })",
        'Expected: visible',
        'Timeout: 15000ms',
        'Error: element(s) not found',
        STACK,
      ].join('\n'),
    ),
    [
      'Element is not visible, element not found on the page',
      'Element: button "Save"',
    ],
  );
});

test('toMatchObject on a plain value', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: expect(received).toMatchObject(expected)',
        '',
        '- Expected  - 1',
        '+ Received  + 1',
        '',
        '  Object {',
        '-   "height": 200,',
        '+   "height": 150,',
        '    "width": 400,',
        '  }',
        STACK,
      ].join('\n'),
    ),
    [
      'Value does not match',
      'Expected: "height": 200',
      'Actual: "height": 150',
    ],
  );
});

test('click timeout names the action and the element', () => {
  assert.deepEqual(
    reasons(
      [
        'locator.click: Timeout 15000ms exceeded.',
        'Call log:',
        "  - waiting for getByRole('button', { name: 'Submit' })",
        STACK,
      ].join('\n'),
    ),
    ['Could not click within 15 seconds', 'Element: button "Submit"'],
  );
});

test('waitFor hidden timeout', () => {
  assert.deepEqual(
    reasons(
      [
        'locator.waitFor: Timeout 15000ms exceeded.',
        'Call log:',
        "  - waiting for getByRole('dialog') to be hidden",
        '    14 × locator resolved to visible <div role="dialog">…</div>',
      ].join('\n'),
    ),
    ['Element is still visible after 15 seconds', 'Element: dialog'],
  );
});

test('long locators read as a path', () => {
  assert.equal(
    describeLocator(
      "getByRole('dialog', { name: 'Thanks' }).getByRole('row').filter({ has: getByRole('cell', { name: 'Gender', exact: true }) }).getByRole('cell').nth(1)",
    ),
    'dialog "Thanks" › row containing cell "Gender" › cell #2',
  );
});

test('plain errors stay as they are', () => {
  assert.deepEqual(reasons('Error: Resizable box is not visible\n' + STACK), [
    'Resizable box is not visible',
  ]);
  assert.deepEqual(reasons(undefined), ['Failed without an error message']);
});

test('UIAssert.text', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: Gender value in the confirmation popup should display "Female" | last attempt: Expected "Female", received "Male" | attempts: 48, elapsed: 5003ms, timeout: 5000ms',
        STACK,
      ].join('\n'),
    ),
    [
      'Text does not match',
      'Expected: "Female"',
      'Actual: "Male"',
      'Element: Gender value in the confirmation popup',
    ],
  );
});

test('UIAssert.texts shows only the cells that differ', () => {
  assert.deepEqual(
    reasons(
      'Error: Row for user a@b.c should display ["Cierra","Vegaa",""] | last attempt: Expected ["Cierra","Vegaa",""], received ["Cierra","Vega",""] | attempts: 3, elapsed: 5000ms, timeout: 5000ms',
    ),
    [
      'Text does not match',
      'Expected: "Vegaa"',
      'Actual: "Vega"',
      'Element: Row for user a@b.c',
    ],
  );
});

test('UIAssert.count', () => {
  assert.deepEqual(
    reasons(
      'Error: Table rows should have 4 element(s) | last attempt: Expected 4, received 3 | attempts: 50, elapsed: 5001ms, timeout: 5000ms',
    ),
    [
      'Element count does not match',
      'Expected: 4',
      'Actual: 3',
      'Element: Table rows',
    ],
  );
});

test('UIAssert with a Playwright timeout in the last attempt', () => {
  assert.deepEqual(
    reasons(
      [
        'Error: Confirmation popup should contain text "Thanks" | last attempt: locator.textContent: Timeout 15000ms exceeded.',
        'Call log:',
        "  - waiting for getByRole('dialog')",
        ' | attempts: 1, elapsed: 15002ms, timeout: 5000ms',
      ].join('\n'),
    ),
    [
      'Text does not contain the expected value, element not found on the page',
      'Element: Confirmation popup',
    ],
  );
});

test('UIAssert.visible', () => {
  assert.deepEqual(
    reasons(
      'Error: Form Registration should be visible | last attempt: Element is not visible | attempts: 50, elapsed: 5000ms, timeout: 5000ms',
    ),
    ['Element is not visible', 'Element: Form Registration'],
  );
});
