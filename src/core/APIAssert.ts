import { isDeepStrictEqual } from 'node:util';

import type { APIReply } from './APIAction.ts';
import { maskedJson, maskText } from './mask-secrets.ts';

const MAX_RESPONSE_LENGTH = 1000;

// A reply does not change after it arrives, so these checks run once instead of retrying like UIAssert.
export class APIAssert {
  private constructor() {}

  static async status(reply: APIReply, expected: number): Promise<void> {
    if (reply.status !== expected) {
      APIAssert.fail(reply, 'Response status does not match', {
        expected: String(expected),
        received: String(reply.status),
      });
    }
  }

  // Use dots for nested fields. On a list, the name collects that field from every item: "books.isbn".
  static async field(
    reply: APIReply,
    field: string,
    expected: unknown,
  ): Promise<void> {
    const actual = readField(reply.body, field);

    if (!isDeepStrictEqual(actual, expected)) {
      APIAssert.fail(reply, 'Response field does not match', {
        field,
        expected: show(expected, field),
        received: show(actual, field),
      });
    }
  }

  static async fieldFilled(reply: APIReply, field: string): Promise<void> {
    const actual = readField(reply.body, field);

    if (actual === undefined || actual === null || actual === '') {
      APIAssert.fail(reply, 'Response field is missing or empty', {
        field,
        expected: 'any value',
        received: show(actual, field),
      });
    }
  }

  static async body(reply: APIReply, expected: unknown): Promise<void> {
    if (!isDeepStrictEqual(reply.body, expected)) {
      APIAssert.fail(reply, 'Response body does not match', {
        expected: show(expected),
        received: responseText(reply),
      });
    }
  }

  static async emptyBody(reply: APIReply): Promise<void> {
    if (reply.text !== '') {
      APIAssert.fail(reply, 'Response body does not match', {
        expected: '(empty)',
        received: responseText(reply),
      });
    }
  }

  private static fail(
    reply: APIReply,
    reason: string,
    {
      field,
      expected,
      received,
    }: { field?: string; expected: string; received: string },
  ): never {
    throw new Error(
      [
        reason,
        `endpoint: ${reply.endpoint}`,
        `status: HTTP ${reply.status}`,
        ...(field ? [`field: ${field}`] : []),
        `expected: ${expected}`,
        `received: ${received}`,
        `response: ${responseText(reply)}`,
      ].join(' | '),
    );
  }
}

function readField(body: unknown, field: string): unknown {
  return field.split('.').reduce<unknown>((value, key) => {
    if (Array.isArray(value) && !/^\d+$/.test(key)) {
      return value.map((item) => readField(item, key));
    }
    return value !== null && typeof value === 'object'
      ? (value as Record<string, unknown>)[key]
      : undefined;
  }, body);
}

function show(value: unknown, field = ''): string {
  return value === undefined
    ? '(missing)'
    : maskedJson(value, field.split('.').at(-1));
}

function responseText(reply: APIReply): string {
  if (reply.text === '') return '(empty)';
  const text =
    reply.body === undefined
      ? maskText(reply.text.replace(/\s+/g, ' ').trim())
      : maskedJson(reply.body);
  return text.length > MAX_RESPONSE_LENGTH
    ? `${text.slice(0, MAX_RESPONSE_LENGTH - 1)}…`
    : text;
}
