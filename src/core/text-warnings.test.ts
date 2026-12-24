import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Page } from 'playwright';

import {
  findNormalizedMatch,
  normalizeText,
  recordTextWarning,
  takeTextWarnings,
} from './text-warnings.ts';

test('normalizeText ignores case, punctuation, and spacing', () => {
  assert.equal(
    normalizeText('  Form  Was Sent!  '),
    normalizeText('form was sent'),
  );
  assert.equal(normalizeText('“Saved”, thanks.'), 'saved thanks');
});

test('normalizeText keeps typos and different wording apart', () => {
  assert.notEqual(normalizeText('Password'), normalizeText('Pasword'));
  assert.notEqual(normalizeText('Name'), normalizeText('Last Name'));
  assert.notEqual(normalizeText('1,000'), normalizeText('10,000'));
});

test('findNormalizedMatch matches a whole line, not a substring', () => {
  const area = 'Details\nLast Name\nMobile Number.';
  assert.equal(findNormalizedMatch(area, 'Name'), undefined);
  assert.equal(findNormalizedMatch(area, 'last name'), 'Last Name');
  assert.equal(findNormalizedMatch(area, 'mobile number'), 'Mobile Number.');
});

test('findNormalizedMatch matches the whole area text when it spans lines', () => {
  assert.equal(
    findNormalizedMatch('Form was\nsent.', 'Form Was Sent'),
    'Form was sent.',
  );
  assert.equal(findNormalizedMatch('Form', ''), undefined);
});

test('text warnings are kept per page and cleared when taken', () => {
  const pageA = {} as Page;
  const pageB = {} as Page;
  const warning = { element: 'Title', expected: 'A', actual: 'a' };
  recordTextWarning(pageA, warning);
  assert.deepEqual(takeTextWarnings(pageB), []);
  assert.deepEqual(takeTextWarnings(pageA), [warning]);
  assert.deepEqual(takeTextWarnings(pageA), []);
});
