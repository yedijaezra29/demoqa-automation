import type { APIRequestContext } from 'playwright';

import { maskedJson, maskText } from './mask-secrets.ts';

/** One request and its response, already masked, for the report. */
export interface ApiCall {
  endpoint: string;
  withToken: boolean;
  request?: string;
  status?: number;
  response?: string;
  error?: string;
  durationMs: number;
}

const MAX_LENGTH = 10_000;

const calls = new WeakMap<APIRequestContext, ApiCall[]>();

export function recordApiCall(request: APIRequestContext, call: ApiCall): void {
  const list = calls.get(request) ?? [];
  list.push(call);
  calls.set(request, list);
}

export function takeApiCalls(request: APIRequestContext): ApiCall[] {
  const list = calls.get(request) ?? [];
  calls.delete(request);
  return list;
}

export function readableBody(body: unknown, text = ''): string | undefined {
  const readable =
    body === undefined
      ? maskText(text)
      : JSON.stringify(JSON.parse(maskedJson(body)), null, 2);

  return readable.length > MAX_LENGTH
    ? `${readable.slice(0, MAX_LENGTH)}\n… ${readable.length - MAX_LENGTH} more characters`
    : readable || undefined;
}
