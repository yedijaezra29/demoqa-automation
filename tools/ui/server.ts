import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { basename, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  cleanReports,
  deleteReports,
  listReports,
  reportsInUse,
} from '../report/clean.ts';
import { catalog, planRun } from './catalog.ts';
import { Runner } from './runner.ts';
import { diagnosticState, sourceLink, triageRulesFile } from './diagnostics.ts';
import { removeTriageRule, saveTriageRule } from '../report/triage.ts';
import { latestReport } from '../report/writer.ts';
import { readHistory } from './history.ts';
import { SuiteStore } from './suites.ts';
import { CODE_DIRS, CodeFingerprint, STALE_MESSAGE } from './stale.ts';
import {
  prepareReview,
  PROFILE_FIELDS,
  storedReview,
  ProfileStore,
  workspaceInputs,
} from './profiles.ts';
import {
  activeCycle,
  attachRun,
  caseIdentity,
  closeCycle,
  historyRevision,
  LARGE_RUN,
  openCycle,
} from '../report/history.ts';
import {
  keepDays,
  parseDays,
  pruneReports,
  readRetentionDays,
  writeRetentionDays,
} from '../report/prune.ts';
import { zipReport } from '../report/zip.ts';

const ASSETS = fileURLToPath(new URL('./public/', import.meta.url));
const CODE_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const REPORT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function reportFile(
  root: string,
  dir: string | undefined,
  html: string | undefined,
  path: string,
) {
  if (!dir || !html) return undefined;
  const base = resolve(root, dir);
  const inside = relative(resolve(root, 'reports'), base);
  if (!inside || inside.startsWith('..')) return undefined;
  const rest = decodeURIComponent(path.slice('/report/'.length));
  if (rest && !/^(data\.js|shots\/[\w.-]+)$/.test(rest)) return undefined;
  const file = rest ? join(base, rest) : resolve(root, html);
  const type = REPORT_TYPES[extname(file)];
  return type && existsSync(file) ? { path: file, type } : undefined;
}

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
    throw new Error('Request is invalid.');
  return value as Record<string, unknown>;
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(value));
}

function reviewChanged(response: ServerResponse): void {
  json(
    response,
    {
      error: 'The run inputs changed. Review the run again.',
      code: 'REVIEW_CHANGED',
    },
    409,
  );
}

function historyDays(query: URLSearchParams): number | undefined {
  const value = query.get('days');
  return value === null
    ? undefined
    : parseDays(value, 'Enter a period from 1 to 36500 days.');
}

async function downloadFile(
  response: ServerResponse,
  file: string,
  type: string,
) {
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`,
  });
  await pipeline(createReadStream(file), response);
}

export function uiServer(
  root: string,
  runner = new Runner(root),
  fingerprint = new CodeFingerprint(CODE_ROOT, CODE_DIRS),
) {
  const token = randomBytes(24).toString('hex');
  const reviewKey = randomBytes(32);
  const suites = new SuiteStore(root, () => catalog(root));
  const profiles = new ProfileStore(root);
  let exportInProgress = false;
  const server = createServer((request, response) => {
    void handle(request, response).catch((error: Error) =>
      response.headersSent
        ? response.destroy(error)
        : json(response, { error: error.message }, 400),
    );
  });

  function staleBlocked(response: ServerResponse): boolean {
    if (!fingerprint.stale()) return false;
    json(response, { error: STALE_MESSAGE, code: 'STALE' }, 409);
    return true;
  }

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
      json(response, { error: 'Host is not allowed.' }, 403);
      return;
    }
    const origin = `http://${host}`;
    if (request.headers.origin && request.headers.origin !== origin) {
      json(response, { error: 'Origin is not allowed.' }, 403);
      return;
    }
    const { pathname: path, searchParams: query } = new URL(
      request.url ?? '/',
      origin,
    );
    if (request.method === 'GET' && path === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === 'GET' && path === '/api/catalog') {
      const source = catalog(root);
      json(response, {
        ...source,
        cases: source.cases.map((item) => ({
          ...item,
          historyId: caseIdentity(item.file, item.code, item.name).id,
        })),
        suites: suites.read(),
        token,
        root,
        branch: execFileSync('git', ['branch', '--show-current'], {
          cwd: root,
          encoding: 'utf8',
        }).trim(),
      });
      return;
    }
    if (request.method === 'GET' && path === '/api/profiles') {
      json(response, {
        profiles: profiles.read().map(({ id, name }) => ({ id, name })),
      });
      return;
    }
    if (request.method === 'GET' && path === '/api/reports/retention') {
      json(response, { days: readRetentionDays(root) });
      return;
    }
    if (request.method === 'GET' && path === '/api/reports') {
      json(response, listReports(join(root, 'reports')));
      return;
    }
    if (request.method === 'GET' && path === '/api/screenshot') {
      const image = runner.screenshot(
        query.get('run') ?? '',
        Number(query.get('case')),
        Number(query.get('n')),
      );
      if (!image) {
        json(
          response,
          { error: 'This screenshot is no longer available.' },
          404,
        );
        return;
      }
      response.setHeader('Content-Security-Policy', "default-src 'none'");
      response.setHeader('Cache-Control', 'private, max-age=3600');
      response.writeHead(200, { 'Content-Type': image.type });
      response.end(image.body);
      return;
    }
    if (request.method === 'GET' && path === '/api/history') {
      json(response, readHistory(root, Date.now(), historyDays(query)));
      return;
    }
    if (request.method === 'GET' && path === '/api/state') {
      json(response, {
        ...diagnosticState(root, runner.state),
        historyRevision: historyRevision(root),
        stale: fingerprint.stale(),
      });
      return;
    }
    if (request.method === 'POST') {
      if (request.headers['x-runner-token'] !== token) {
        json(
          response,
          { error: 'The runner session changed. Reload the page.' },
          403,
        );
        return;
      }
      const input = await body(request);
      if (path === '/api/profiles') {
        const result = profiles.change(input, workspaceInputs(root).env);
        json(response, {
          savedId: result.savedId,
          profiles: result.profiles.map(({ id, name }) => ({ id, name })),
        });
        return;
      }
      if (path === '/api/cycles') {
        const days = historyDays(query);
        if (runner.busy || reportsInUse(join(root, 'reports')))
          throw new Error('Wait for the current run to finish.');
        if (input.action === 'open') {
          const source = catalog(root);
          const cases =
            input.ids === undefined
              ? source.cases
              : planRun(source, input.ids).cases;
          openCycle(
            root,
            input.name,
            cases.map((item) => caseIdentity(item.file, item.code, item.name)),
          );
        } else if (input.action === 'close') closeCycle(root, input.cycle);
        else if (input.action === 'attach')
          attachRun(root, input.run, input.cycle);
        else throw new Error('Unknown cycle action.');
        json(response, readHistory(root, Date.now(), days));
        return;
      }
      if (path === '/api/reports/retention') {
        if (
          runner.busy ||
          exportInProgress ||
          reportsInUse(join(root, 'reports'))
        )
          throw new Error(
            'Wait for the current run or report export to finish.',
          );
        json(response, { days: writeRetentionDays(root, input.days) });
        return;
      }
      if (path === '/api/reports/prune') {
        if (runner.busy || exportInProgress)
          throw new Error(
            'Wait for the current run or report export to finish.',
          );
        const apply = input.apply === true;
        if (apply && typeof input.signature !== 'string')
          throw new Error('Preview the folders before deleting them.');
        json(
          response,
          pruneReports(root, keepDays(input.keepDays), {
            apply,
            expected:
              typeof input.signature === 'string' ? input.signature : undefined,
          }),
        );
        return;
      }
      if (path === '/api/reports/zip') {
        if (runner.busy || exportInProgress)
          throw new Error('Wait for the current run or ZIP export to finish.');
        const html = latestReport(join(root, 'reports'))?.html;
        if (!html)
          throw new Error(
            'No HTML report found. Generate it first: npm run report.',
          );
        exportInProgress = true;
        try {
          const file = await zipReport(
            html,
            input.language === 'id' ? 'id' : 'en',
          );
          await downloadFile(response, file, 'application/zip');
        } finally {
          exportInProgress = false;
        }
        return;
      }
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
          throw new Error('This code file is unavailable in the workspace.');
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
        const execute = path === '/api/run';
        if (execute && runner.busy) {
          json(response, { error: 'The previous run is still active.' }, 409);
          return;
        }
        if (execute && typeof input.revision !== 'string') {
          json(
            response,
            {
              error: 'Review the run before starting it.',
              code: 'REVIEW_REQUIRED',
            },
            409,
          );
          return;
        }
        const reviewed =
          execute ||
          input.review === true ||
          ['profileId', 'revision', ...PROFILE_FIELDS].some(
            (key) => input[key] !== undefined,
          );
        if (reviewed && staleBlocked(response)) return;
        const workspace = reviewed ? workspaceInputs(root) : undefined;
        const plan = planRun(catalog(root), input.ids);
        const preparation = workspace
          ? prepareReview(root, plan, input, profiles, workspace, reviewKey)
          : undefined;
        const runPlan = preparation
          ? { ...plan, review: preparation.review }
          : plan;
        if (execute) {
          if (input.revision !== preparation?.review.revision) {
            reviewChanged(response);
            return;
          }
          if (
            plan.cases.length >= LARGE_RUN &&
            !activeCycle(root) &&
            !process.env.CYCLE &&
            input.unassigned !== true
          ) {
            json(
              response,
              { error: 'No active regression cycle.', code: 'NO_CYCLE' },
              409,
            );
            return;
          }
          runner.start(
            preparation
              ? { ...plan, review: storedReview(preparation.review) }
              : plan,
            preparation?.inputs,
          );
          json(response, runner.state);
        } else json(response, runPlan);
        return;
      }
      if (path === '/api/reports/clean') {
        if (
          runner.busy ||
          exportInProgress ||
          reportsInUse(join(root, 'reports'))
        ) {
          json(
            response,
            {
              error:
                'A test run is still writing reports. Wait for it to finish.',
            },
            409,
          );
          return;
        }
        const dir = join(root, 'reports');
        const all = input.all === true;
        const deleted =
          input.names === undefined
            ? cleanReports(dir, all)
            : deleteReports(dir, input.names);
        if (
          !runner.state.reportHtml ||
          !existsSync(join(root, runner.state.reportHtml))
        )
          runner.state.report = false;
        json(response, {
          deleted,
          state: diagnosticState(root, runner.state),
        });
        return;
      }
      if (path === '/api/triage-rule') {
        const file = triageRulesFile(root);
        const rules =
          input.action === 'delete'
            ? removeTriageRule(input.match, file)
            : saveTriageRule(input, file);
        json(response, { rules, state: diagnosticState(root, runner.state) });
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
        '/i18n.js': { path: join(ASSETS, 'i18n.js'), type: 'text/javascript' },
        '/overview.js': {
          path: join(ASSETS, 'overview.js'),
          type: 'text/javascript',
        },
        '/overview.css': {
          path: join(ASSETS, 'overview.css'),
          type: 'text/css',
        },
        '/controls.css': {
          path: join(ASSETS, 'controls.css'),
          type: 'text/css',
        },
        '/style.css': { path: join(ASSETS, 'style.css'), type: 'text/css' },
      };
      if (
        path === '/report' &&
        (runner.state.report || latestReport(join(root, 'reports')))
      ) {
        response.writeHead(302, { Location: '/report/' });
        response.end();
        return;
      }
      const latest = latestReport(join(root, 'reports'));
      const file = path.startsWith('/report/')
        ? runner.state.report
          ? reportFile(
              root,
              runner.state.reportDir,
              runner.state.reportHtml,
              path,
            )
          : latest
            ? reportFile(
                root,
                relative(root, latest.dir),
                relative(root, latest.html),
                path,
              )
            : undefined
        : files[path];
      if (file && existsSync(file.path)) {
        response.setHeader(
          'Content-Security-Policy',
          path.startsWith('/report/')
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
