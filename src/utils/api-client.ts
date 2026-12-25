import { request, type APIRequestContext } from 'playwright';

import { env } from '../config/env.ts';

export async function openApiClient(): Promise<APIRequestContext> {
  return await request.newContext({
    baseURL: env.baseUrl,
    ignoreHTTPSErrors: env.ignoreHTTPSErrors,
    timeout: env.timeout,
  });
}
