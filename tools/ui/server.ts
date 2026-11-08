import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { catalog, planRun } from './catalog.ts';
import { Runner } from './runner.ts';
import { diagnosticState, sourceLink } from './diagnostics.ts';
import { SuiteStore } from './suites.ts';

const ASSETS = fileURLToPath(new URL('./public/', import.meta.url));

async function body(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 256000) throw new Error('Request is too large.');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const value: unknown = JSON.parse(text || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Request is not valid.');
  return value as Record<string, unknown>;
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(value));
}

export function uiServer(root: string, runner = new Runner(root)) {
  const token = randomBytes(24).toString('hex');
  const suites = new SuiteStore(root, () => catalog(root));
  const server = createServer((request, response) => {
    void handle(request, response).catch((error: Error) =>
      json(response, { error: error.message }, 400),
    );
  });

  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const address = server.address();
    const host =
      address && typeof address === 'object' ? `127.0.0.1:${address.port}` : '';
    if (request.headers.host !== host) {
      json(response, { error: 'Host not allowed.' }, 403);
      return;
    }
    const origin = `http://${host}`;
    if (request.headers.origin && request.headers.origin !== origin) {
      json(response, { error: 'Origin not allowed.' }, 403);
      return;
    }
    const path = new URL(request.url ?? '/', origin).pathname;
    if (request.method === 'GET' && path === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === 'GET' && path === '/api/catalog') {
      json(response, {
        ...catalog(root),
        suites: suites.read(),
        token,
        root,
      });
      return;
    }
    if (request.method === 'GET' && path === '/api/state') {
      json(response, diagnosticState(root, runner.state));
      return;
    }
    if (request.method === 'POST') {
      if (request.headers['x-runner-token'] !== token) {
        json(
          response,
          { error: 'The UI session changed. Reload the page.' },
          403,
        );
        return;
      }
      const input = await body(request);
      if (path === '/api/open-source') {
        const location =
          typeof input.file === 'string'
            ? sourceLink(
                root,
                input.file,
                Number(input.line),
                Number(input.column ?? 1),
              )
            : undefined;
        if (!location?.available)
          throw new Error('That code file is not in this workspace.');
        const command =
          process.platform === 'darwin'
            ? 'open'
            : process.platform === 'win32'
              ? 'explorer.exe'
              : 'xdg-open';
        await promisify(execFile)(command, [location.href]);
        json(response, { opened: true });
        return;
      }

      if (path === '/api/plan' || path === '/api/run') {
        const plan = planRun(catalog(root), input.ids);
        if (path === '/api/run') {
          if (runner.busy) {
            json(response, { error: 'The previous run is still going.' }, 409);
            return;
          }
          runner.start(plan);
          json(response, runner.state);
        } else json(response, plan);
        return;
      }
      if (path === '/api/stop') {
        runner.stop();
        json(response, runner.state);
        return;
      }
      if (path === '/api/suites') {
        if (input.action === 'delete') suites.remove(String(input.id));
        else {
          planRun(catalog(root), input.ids);
          suites.save(input as { id?: string; name: string; ids: string[] });
        }
        json(response, suites.read());
        return;
      }
    }
    if (request.method === 'GET') {
      const files: Record<string, { path: string; type: string }> = {
        '/': { path: join(ASSETS, 'index.html'), type: 'text/html' },
        '/app.js': { path: join(ASSETS, 'app.js'), type: 'text/javascript' },
        '/style.css': { path: join(ASSETS, 'style.css'), type: 'text/css' },
      };
      if (path === '/report' && runner.state.report) {
        files['/report'] = {
          path: join(root, 'reports/test-report.html'),
          type: 'text/html',
        };
      }
      const file = files[path];
      if (file && existsSync(file.path)) {
        response.setHeader(
          'Content-Security-Policy',
          path === '/report'
            ? "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
            : "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        );
        response.writeHead(200, {
          'Content-Type': `${file.type}; charset=utf-8`,
        });
        response.end(readFileSync(file.path));
        return;
      }
    }
    json(response, { error: 'Page not found.' }, 404);
  }

  return { server, runner };
}
