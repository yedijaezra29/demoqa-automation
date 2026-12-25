import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

import { request, type APIRequestContext } from 'playwright';

import { reasons } from '../../tools/report/failure-message.ts';
import { autoGroup, describeCause } from '../../tools/report/triage.ts';
import { APIAction, type APIReply } from './APIAction.ts';
import { APIAssert } from './APIAssert.ts';
import { takeApiCalls } from './api-calls.ts';

const SECRET = 'eyJhbGciOi.eyJ1c2VyIjoi.c2lnbmF0dXJl';
const PASSWORD = 'Secret1!pass';

const server = createServer(async (incoming, response) => {
  if (incoming.url === '/slow') return;
  if (incoming.url === '/drop') {
    incoming.socket.destroy();
    return;
  }
  if (incoming.url === '/gateway') {
    response.writeHead(502, { 'content-type': 'text/html' });
    response.end('<html>\n  <h1>Bad Gateway</h1>\n</html>');
    return;
  }
  if (incoming.url === '/empty') {
    response.writeHead(204).end();
    return;
  }
  response.writeHead(201, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      method: incoming.method,
      url: incoming.url,
      auth: incoming.headers.authorization ?? null,
      sent: await readBody(incoming),
    }),
  );
});

async function readBody(incoming: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of incoming) text += chunk;
  return text ? JSON.parse(text) : null;
}

let api: APIRequestContext;
let impatientApi: APIRequestContext;

before(async () => {
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  const baseURL = `http://127.0.0.1:${port}`;
  api = await request.newContext({ baseURL });
  impatientApi = await request.newContext({ baseURL, timeout: 300 });
});

after(async () => {
  await api.dispose();
  await impatientApi.dispose();
  server.closeAllConnections();
  server.close();
});

const reply = (status: number, body: unknown): APIReply => ({
  endpoint: 'POST /Account/v1/User',
  status,
  body,
  text: body === undefined ? '' : JSON.stringify(body),
});

async function failure(check: Promise<unknown>): Promise<string> {
  try {
    await check;
  } catch (error) {
    return String(error);
  }
  throw new Error('The check passed, but it should have failed');
}

test('each method sends its body, query, and token', async () => {
  const sent = { userName: 'qa' };
  const options = { token: 'abc', body: sent, params: { UserId: 'a b' } };
  const replies = [
    await APIAction.get(api, '/user', { params: { UserId: 'a b' } }),
    await APIAction.post(api, '/user', options),
    await APIAction.put(api, '/user', options),
    await APIAction.delete(api, '/user', options),
  ];

  assert.deepEqual(
    replies.map(({ endpoint, status }) => `${endpoint} ${status}`),
    ['GET', 'POST', 'PUT', 'DELETE'].map(
      (method) => `${method} /user?UserId=a+b 201`,
    ),
  );
  assert.deepEqual(replies[0].body, {
    method: 'GET',
    url: '/user?UserId=a+b',
    auth: null,
    sent: null,
  });
  for (const { body } of replies.slice(1)) {
    await APIAssert.field({ ...replies[1], body }, 'auth', 'Bearer abc');
    await APIAssert.field({ ...replies[1], body }, 'sent', sent);
  }
});

test('an error status, an HTML page, and an empty response are still replies', async () => {
  const gateway = await APIAction.get(api, '/gateway');
  const empty = await APIAction.delete(api, '/empty');

  assert.equal(gateway.status, 502);
  assert.equal(gateway.body, undefined);
  assert.equal(empty.status, 204);
  await APIAssert.emptyBody(empty);

  const message = await failure(APIAssert.status(gateway, 200));
  assert.deepEqual(reasons(message), [
    'Response status does not match',
    'Expected: 200',
    'Actual: 502',
    'Endpoint: GET /gateway',
    'Status: HTTP 502',
    'Response: <html> <h1>Bad Gateway</h1> </html>',
  ]);
  assert.equal(autoGroup(reasons(message)[0], message), 'environment');
});

test('a request without a response is an environment issue and never prints the token', async () => {
  const options = { token: SECRET, body: { password: PASSWORD } };
  const slow = await failure(APIAction.post(impatientApi, '/slow', options));
  const dropped = await failure(APIAction.post(api, '/drop', options));

  assert.deepEqual(reasons(slow), [
    'Request got no response within 0.3 seconds',
    'Endpoint: POST /slow',
  ]);
  assert.match(
    reasons(dropped)[0],
    /^Request failed before a response arrived \(.+\)$/,
  );
  for (const message of [slow, dropped]) {
    assert.equal(autoGroup(reasons(message)[0], message), 'environment');
    assert.doesNotMatch(message, /eyJ|Secret1/);
  }
});

test('every request is recorded for the report without tokens or passwords', async () => {
  takeApiCalls(api);
  await APIAction.post(api, '/user', {
    token: SECRET,
    body: { userName: 'qa', password: PASSWORD, token: null },
  });
  await APIAction.delete(api, '/empty');
  await APIAction.get(api, '/gateway');
  await failure(APIAction.post(api, '/drop', { token: SECRET }));

  const calls = takeApiCalls(api);
  assert.deepEqual(
    calls.map(({ endpoint, status, withToken }) => [
      endpoint,
      status,
      withToken,
    ]),
    [
      ['POST /user', 201, true],
      ['DELETE /empty', 204, false],
      ['GET /gateway', 502, false],
      ['POST /drop', undefined, true],
    ],
  );
  assert.deepEqual(JSON.parse(calls[0].request!), {
    userName: 'qa',
    password: '***',
    token: null,
  });
  assert.deepEqual(JSON.parse(calls[0].response!), {
    method: 'POST',
    url: '/user',
    auth: 'Bearer ***',
    sent: { userName: 'qa', password: '***', token: null },
  });
  assert.equal(calls[1].request, undefined);
  assert.equal(calls[1].response, undefined);
  assert.match(calls[2].response!, /Bad Gateway/);
  assert.match(calls[3].error!, /^Request failed before a response arrived/);
  assert.doesNotMatch(JSON.stringify(calls), /eyJ|Secret1/);
  assert.deepEqual(takeApiCalls(api), []);
});

test('a wrong field shows the field, both values, the endpoint, and the response', async () => {
  const exists = reply(406, { code: '1204', message: 'User exists!' });
  await APIAssert.status(exists, 406);
  await APIAssert.field(exists, 'message', 'User exists!');

  const message = await failure(
    APIAssert.field(exists, 'message', 'User not found!'),
  );
  assert.deepEqual(reasons(message), [
    'Response field does not match',
    'Expected: "User not found!"',
    'Actual: "User exists!"',
    'Field: message',
    'Endpoint: POST /Account/v1/User',
    'Status: HTTP 406',
    'Response: {"code":"1204","message":"User exists!"}',
  ]);
  assert.equal(autoGroup(reasons(message)[0], message), 'defect');
});

test('a field name collects values from a list, and a missing field says so', async () => {
  const user = reply(200, { books: [{ isbn: '1' }, { isbn: '2' }] });
  await APIAssert.field(user, 'books.isbn', ['1', '2']);
  await APIAssert.field(user, 'books.1.isbn', '2');

  assert.deepEqual(
    reasons(await failure(APIAssert.field(user, 'books.isbn', ['1']))).slice(
      1,
      4,
    ),
    ['Expected: ["1"]', 'Actual: ["1","2"]', 'Field: books.isbn'],
  );
  assert.equal(
    reasons(await failure(APIAssert.field(user, 'userId', 'x')))[2],
    'Actual: (missing)',
  );
});

test('a whole body is compared once and not repeated as the response', async () => {
  await APIAssert.body(reply(200, true), true);

  assert.deepEqual(
    reasons(await failure(APIAssert.body(reply(200, false), true))),
    [
      'Response body does not match',
      'Expected: true',
      'Actual: false',
      'Endpoint: POST /Account/v1/User',
      'Status: HTTP 200',
    ],
  );
  assert.equal(
    reasons(await failure(APIAssert.emptyBody(reply(200, { code: '1' }))))[2],
    'Actual: {"code":"1"}',
  );
});

test('tokens and passwords are masked, but a null token stays visible', async () => {
  const filled = reply(200, { token: SECRET, user: { password: PASSWORD } });
  await APIAssert.fieldFilled(filled, 'token');

  for (const message of [
    await failure(APIAssert.status(filled, 201)),
    await failure(APIAssert.field(filled, 'token', 'other-token')),
    await failure(APIAssert.field(filled, 'user', { password: 'x' })),
  ]) {
    assert.doesNotMatch(message, /eyJ|Secret1|other-token/);
    assert.match(message, /\*\*\*/);
  }
  assert.deepEqual(
    reasons(
      await failure(
        APIAssert.fieldFilled(reply(200, { token: null }), 'token'),
      ),
    ).slice(0, 4),
    [
      'Response field is missing or empty',
      'Expected: any value',
      'Actual: null',
      'Field: token',
    ],
  );
});

test('failures on the same endpoint group together even when the user id differs', () => {
  const cause = (id: string) =>
    describeCause(
      `Error: Response status does not match | endpoint: GET /Account/v1/User/${id} | status: HTTP 401 | expected: 200 | received: 401 | response: {}`,
    );

  assert.deepEqual(cause('96c37de9-d211-4e9e-b39b-16c60d3a61bf'), {
    title: 'Response status does not match',
    element: 'GET /Account/v1/User/…',
  });
  assert.deepEqual(
    cause('96c37de9-d211-4e9e-b39b-16c60d3a61bf'),
    cause('2e2d1f74-05ea-4296-bccd-c50719a6fa64'),
  );
});
