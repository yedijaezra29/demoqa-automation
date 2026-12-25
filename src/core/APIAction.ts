import type { APIRequestContext } from 'playwright';

import { type ApiCall, readableBody, recordApiCall } from './api-calls.ts';
import { maskText } from './mask-secrets.ts';

export interface APIReply {
  /** Method and path, for example "POST /Account/v1/User". */
  endpoint: string;
  status: number;
  /** Parsed JSON, or undefined when the response is empty or not JSON. */
  body: unknown;
  text: string;
}

export interface APIRequestOptions {
  token?: string;
  body?: unknown;
  params?: Record<string, string>;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export class APIAction {
  private constructor() {}

  static async get(
    request: APIRequestContext,
    path: string,
    options?: APIRequestOptions,
  ): Promise<APIReply> {
    return await APIAction.send(request, 'GET', path, options);
  }

  static async post(
    request: APIRequestContext,
    path: string,
    options?: APIRequestOptions,
  ): Promise<APIReply> {
    return await APIAction.send(request, 'POST', path, options);
  }

  static async put(
    request: APIRequestContext,
    path: string,
    options?: APIRequestOptions,
  ): Promise<APIReply> {
    return await APIAction.send(request, 'PUT', path, options);
  }

  static async delete(
    request: APIRequestContext,
    path: string,
    options?: APIRequestOptions,
  ): Promise<APIReply> {
    return await APIAction.send(request, 'DELETE', path, options);
  }

  // Any status code is a normal reply. Only a request without a response throws.
  private static async send(
    request: APIRequestContext,
    method: Method,
    path: string,
    { token, body, params }: APIRequestOptions = {},
  ): Promise<APIReply> {
    const url = params ? `${path}?${new URLSearchParams(params)}` : path;
    const endpoint = `${method} ${url}`;
    const started = performance.now();
    const record = (outcome: Pick<ApiCall, 'status' | 'response' | 'error'>) =>
      recordApiCall(request, {
        endpoint: maskText(endpoint),
        withToken: Boolean(token),
        request: readableBody(body),
        durationMs: Math.round(performance.now() - started),
        ...outcome,
      });

    try {
      const response = await request.fetch(url, {
        method,
        data: body,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      const text = await response.text();
      const reply = {
        endpoint,
        status: response.status(),
        body: parseJson(text),
        text,
      };
      record({
        status: reply.status,
        response: readableBody(reply.body, text),
      });
      return reply;
    } catch (error) {
      const reason = noResponse(error);
      record({ error: reason });
      throw new Error(`${reason} | endpoint: ${endpoint}`);
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Playwright's call log prints the Authorization header, so only its first line is kept.
function noResponse(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const head = message.split('\n')[0].replace(/^apiRequestContext\.\w+: /, '');
  const timeout = /^Timeout (\d+)ms exceeded/.exec(head);

  return timeout
    ? `Request got no response within ${Number(timeout[1]) / 1000} seconds`
    : `Request failed before a response arrived (${maskText(head)})`;
}
