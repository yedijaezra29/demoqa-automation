import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

import type { Envelope } from '@cucumber/messages';

import { DATA_FILES, type DataSet } from '../../test-data/data-files.ts';
import { latestReport } from '../report/writer.ts';
import type { Plan } from './catalog.ts';
import { Progress } from './progress.ts';
import type { ReviewedInputs, StoredReview } from './profiles.ts';

type RunPlan = Plan & { review?: StoredReview };

const SHOT_TYPES: Record<string, string> = {
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

type Phase =
  | 'idle'
  | 'running'
  | 'stopping'
  | 'reporting'
  | 'finished'
  | 'failed'
  | 'stopped';

export interface RunState {
  id?: string;
  phase: Phase;
  plan?: RunPlan;
  cases: Progress['cases'];
  log: string;
  exitCode?: number;
  report: boolean;
  error?: string;
  reportDir?: string;
  reportHtml?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface RunnerOptions {
  lockFile?: string;
  launch?: (
    root: string,
    args: string[],
    overrides?: NodeJS.ProcessEnv,
  ) => ChildProcess;
  report?: (root: string) => Promise<number>;
  withReport?: boolean;
  output?: (text: string) => void;
  colors?: boolean;
}

const INPUT_PREFIX = 'demoqa-run-inputs-';

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function cleanStaleRunInputs(base = tmpdir()): void {
  cleanStaleTemp(INPUT_PREFIX, base);
}

export function cleanStaleTemp(prefix: string, base = tmpdir()): void {
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return;
  }
  for (const name of names) {
    const owner = new RegExp(`^${prefix}(\\d+)-`).exec(name);
    if (!owner || Number(owner[1]) === process.pid) continue;
    if (processAlive(Number(owner[1]))) continue;
    const folder = join(base, name);
    try {
      if (lstatSync(folder).isDirectory())
        rmSync(folder, { recursive: true, force: true });
    } catch {}
  }
}

function child(
  root: string,
  module: string,
  args: string[],
  stop = false,
  colors?: boolean,
  runnerArchive?: string,
  overrides?: NodeJS.ProcessEnv,
): ChildProcess {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...overrides,
    TAGS: '',
    RUNNER_ARCHIVE_ID: runnerArchive,
  };
  delete env.NODE_OPTIONS;
  delete env.FORCE_COLOR;
  if (colors !== undefined) env.FORCE_COLOR = colors ? '1' : '0';
  return fork(join(root, module), args, {
    cwd: root,
    execArgv: [
      '--import',
      'tsx',
      ...(stop ? ['--import', join(root, 'tools/ui/stop-signal.ts')] : []),
    ],
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}

export class Runner {
  state: RunState = { phase: 'idle', cases: [], log: '', report: false };
  done: Promise<void> = Promise.resolve();
  private process?: ChildProcess;
  private progress?: Progress;
  private timer?: ReturnType<typeof setInterval>;
  private offset = 0;
  private lineOffset = 0;
  private tail = '';
  private decoder = new StringDecoder('utf8');
  private stopped = false;
  private lockId?: string;
  private inputDir?: string;
  private readonly lockFile: string;

  constructor(
    readonly root: string,
    private readonly options: RunnerOptions = {},
  ) {
    const common = options.lockFile
      ? ''
      : execFileSync('git', ['rev-parse', '--git-common-dir'], {
          cwd: root,
          encoding: 'utf8',
        }).trim();
    this.lockFile =
      options.lockFile ?? join(resolve(root, common), 'demoqa-runner.lock');
    if (!this.busy) cleanStaleRunInputs();
  }

  get busy(): boolean {
    return ['running', 'stopping', 'reporting'].includes(this.state.phase);
  }

  start(plan: RunPlan, inputs?: ReviewedInputs): void {
    if (this.busy)
      throw new Error(
        'The previous run is still going. Wait for it to finish.',
      );
    this.acquire();
    try {
      const overrides = inputs ? this.writeInputs(plan, inputs) : undefined;
      const id =
        new Date().toISOString().replace(/[:.]/g, '-') +
        '-' +
        randomUUID().slice(0, 8);
      const reports = join(this.root, 'reports');
      const archive = join(reports, 'ui-runs', id);
      mkdirSync(archive, { recursive: true });
      for (const name of ['messages.ndjson', 'run-info.json', 'shots']) {
        if (existsSync(join(reports, name)))
          renameSync(join(reports, name), join(archive, `previous-${name}`));
      }
      writeFileSync(
        join(reports, 'ui-order.json'),
        JSON.stringify(plan.cases.map((item) => item.id)),
      );
      this.offset = 0;
      this.lineOffset = 0;
      this.tail = '';
      this.decoder = new StringDecoder('utf8');
      this.stopped = false;
      this.progress = new Progress(plan.cases);
      this.state = {
        id,
        phase: 'running',
        plan,
        cases: this.progress.cases,
        log: '',
        report: false,
        startedAt: Date.now(),
      };
      const args = [
        '--plugin',
        './tools/ui/order-plugin.ts',
        '--plugin',
        './tools/report/history-plugin.ts',
      ];
      const proc =
        this.options.launch?.(this.root, args, overrides) ??
        child(
          this.root,
          'node_modules/@cucumber/cucumber/bin/cucumber-js',
          args,
          true,
          this.options.colors ?? false,
          id,
          overrides,
        );
      this.process = proc;
      proc.stdout?.on('data', (chunk: Buffer) => this.append(chunk));
      proc.stderr?.on('data', (chunk: Buffer) => this.append(chunk));
      this.timer = setInterval(() => this.poll(), 200);
      this.done = new Promise<void>((resolveDone) => {
        let settled = false;
        const finish = (code: number | null, error?: Error): void => {
          if (settled) return;
          settled = true;
          void this.finish(code, error).finally(resolveDone);
        };
        proc.once('error', (error) => finish(null, error));
        proc.once('close', (code) => finish(code));
      });
      this.recordChild(proc.pid);
    } catch (error) {
      if (this.process) {
        this.state.error = (error as Error).message;
        if (this.state.phase === 'running') this.stop();
        throw error;
      }
      this.state = {
        phase: 'failed',
        cases: [],
        log: '',
        report: false,
        error: (error as Error).message,
      };
      this.releaseRun();
      throw error;
    }
  }

  private writeInputs(
    plan: RunPlan,
    inputs: ReviewedInputs,
  ): NodeJS.ProcessEnv {
    this.inputDir = mkdtempSync(
      join(tmpdir(), `${INPUT_PREFIX}${process.pid}-`),
    );
    const dotenvFile = join(this.inputDir, '.env');
    writeFileSync(dotenvFile, inputs.dotenv, { mode: 0o600 });
    const casesFile = join(this.inputDir, 'cases.json');
    writeFileSync(casesFile, JSON.stringify(plan.cases), { mode: 0o600 });
    const overrides: NodeJS.ProcessEnv = {
      ...inputs.overrides,
      RUNNER_ENV_FILE: dotenvFile,
      RUNNER_REVIEWED_CASES: casesFile,
    };
    for (const [name, text] of Object.entries(inputs.data)) {
      const file = join(this.inputDir, `${name}.json`);
      writeFileSync(file, text, { mode: 0o600 });
      overrides[DATA_FILES[name as DataSet].env] = file;
    }
    return overrides;
  }

  private releaseRun(): void {
    try {
      if (this.inputDir)
        rmSync(this.inputDir, { recursive: true, force: true });
    } catch {
      this.state.error ??= 'Could not remove the temporary run inputs.';
    } finally {
      this.inputDir = undefined;
      this.release();
    }
  }

  stop(): void {
    if (this.state.phase === 'stopping') return;
    if (this.state.phase !== 'running' || !this.process)
      throw new Error('No tests are running.');
    this.stopped = true;
    this.state.phase = 'stopping';
    if (process.platform === 'win32') {
      this.process.send({ type: 'runner-stop' });
    } else {
      this.process.kill('SIGINT');
    }
  }

  private append(chunk: Buffer): void {
    const text = chunk.toString('utf8');
    this.options.output?.(text);
    this.state.log = stripVTControlCharacters(this.state.log + text).slice(
      -50000,
    );
  }

  private poll(): void {
    const file = join(this.root, 'reports/messages.ndjson');
    if (!existsSync(file)) return;
    try {
      const size = statSync(file).size;
      if (size <= this.offset) return;
      const descriptor = openSync(file, 'r');
      const buffer = Buffer.alloc(Math.min(size - this.offset, 1024 * 1024));
      let count: number;
      try {
        count = readSync(descriptor, buffer, 0, buffer.length, this.offset);
      } finally {
        closeSync(descriptor);
      }
      this.offset += count;
      this.tail += this.decoder.write(buffer.subarray(0, count));
      const lines = this.tail.split('\n');
      this.tail = lines.pop() ?? '';
      for (const line of lines) {
        const length = Buffer.byteLength(line);
        const offset = this.lineOffset;
        this.lineOffset += length + 1;
        if (line.trim())
          this.progress?.accept(JSON.parse(line) as Envelope, {
            offset,
            length,
          });
      }
    } catch (error) {
      this.state.error = `Could not read test progress: ${(error as Error).message}`;
    }
  }

  private async finish(code: number | null, error?: Error): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    try {
      const file = join(this.root, 'reports/messages.ndjson');
      while (existsSync(file) && statSync(file).size > this.offset) {
        const offset = this.offset;
        this.poll();
        if (offset === this.offset) break;
      }
      this.progress?.finish(this.stopped);
      this.state.exitCode = code ?? 1;
      if (error) this.state.error = error.message;
      if (
        !this.stopped &&
        this.options.withReport !== false &&
        existsSync(file) &&
        statSync(file).size > 0
      ) {
        this.state.phase = 'reporting';
        const result = await (this.options.report?.(this.root) ??
          this.generateReport());
        const report = latestReport(join(this.root, 'reports'));
        this.state.report = result === 0 && Boolean(report);
        if (this.state.report && report) {
          this.state.reportDir = relative(this.root, report.dir);
          this.state.reportHtml = relative(this.root, report.html);
        }
        if (result !== 0)
          this.state.error =
            'Tests finished, but the report could not be generated. Check the log.';
      }
      this.state.finishedAt = Date.now();
      this.state.phase = this.stopped
        ? 'stopped'
        : error || this.state.error
          ? 'failed'
          : 'finished';
      const runDir = join(this.root, 'reports/ui-runs', this.state.id!);
      writeFileSync(
        join(runDir, 'summary.json'),
        JSON.stringify(this.state, null, 2),
      );
      for (const name of ['messages.ndjson', 'run-info.json']) {
        if (existsSync(join(this.root, 'reports', name))) {
          writeFileSync(
            join(runDir, name),
            readFileSync(join(this.root, 'reports', name)),
          );
        }
      }
      if (existsSync(join(this.root, 'reports/shots')))
        renameSync(join(this.root, 'reports/shots'), join(runDir, 'shots'));
    } catch (failure) {
      this.state.error = (failure as Error).message;
      this.state.phase = 'failed';
    } finally {
      this.process = undefined;
      this.releaseRun();
    }
  }

  screenshot(run: string, index: number, shot: number) {
    if (!this.state.id || run !== this.state.id) return undefined;
    const item = this.state.cases[index]?.screenshots[shot];
    if (!item) return undefined;
    if (item.file) {
      const type = SHOT_TYPES[extname(item.file)];
      const candidates = [
        ...(this.busy
          ? []
          : [join(this.root, 'reports/ui-runs', run, item.file)]),
        join(this.root, 'reports', item.file),
        ...(this.state.reportDir
          ? [join(this.root, this.state.reportDir, item.file)]
          : []),
      ];
      const file = candidates.find((path) => existsSync(path));
      return type && file ? { type, body: readFileSync(file) } : undefined;
    }
    if (item.offset === undefined || item.length === undefined)
      return undefined;
    const archived = join(this.root, 'reports/ui-runs', run, 'messages.ndjson');
    const file =
      !this.busy && existsSync(archived)
        ? archived
        : join(this.root, 'reports/messages.ndjson');
    if (!existsSync(file) || statSync(file).size < item.offset + item.length)
      return undefined;
    const buffer = Buffer.alloc(item.length);
    const descriptor = openSync(file, 'r');
    try {
      readSync(descriptor, buffer, 0, item.length, item.offset);
    } finally {
      closeSync(descriptor);
    }
    try {
      const attachment = (JSON.parse(buffer.toString('utf8')) as Envelope)
        .attachment;
      if (
        !attachment ||
        attachment.contentEncoding !== 'BASE64' ||
        !/^image\/(?:jpeg|png|webp)$/.test(attachment.mediaType)
      )
        return undefined;
      return {
        type: attachment.mediaType,
        body: Buffer.from(attachment.body, 'base64'),
      };
    } catch {
      return undefined;
    }
  }

  private generateReport(): Promise<number> {
    const proc = child(this.root, 'tools/report/cli.ts', ['generate']);
    proc.stdout?.on('data', (chunk: Buffer) => this.append(chunk));
    proc.stderr?.on('data', (chunk: Buffer) => this.append(chunk));
    const result = new Promise<number>((resolveResult) => {
      proc.once('error', () => resolveResult(1));
      proc.once('close', (code) => resolveResult(code ?? 1));
    });
    try {
      this.recordChild(proc.pid);
    } catch (error) {
      this.state.error = (error as Error).message;
      proc.kill('SIGTERM');
    }
    return result;
  }

  private acquire(): void {
    const id = randomUUID();
    const create = (): void =>
      writeFileSync(
        this.lockFile,
        JSON.stringify({ pid: process.pid, id, root: this.root }),
        { flag: 'wx' },
      );
    try {
      create();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const lock = JSON.parse(readFileSync(this.lockFile, 'utf8')) as {
        pid: number;
        childPid?: number;
      };
      const alive = [lock.pid, lock.childPid]
        .filter(
          (pid): pid is number => Number.isInteger(pid) && Number(pid) > 0,
        )
        .some((pid) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch (failure) {
            return (failure as NodeJS.ErrnoException).code !== 'ESRCH';
          }
        });
      if (alive)
        throw new Error(
          'Another runner is active in this repo. Wait for that run to finish.',
        );
      throw new Error(
        `An old run lock is still there: ${this.lockFile}. Make sure the test process has stopped before deleting it.`,
      );
    }
    this.lockId = id;
  }

  private recordChild(childPid: number | undefined): void {
    if (!this.lockId) return;
    const lock = JSON.parse(readFileSync(this.lockFile, 'utf8')) as {
      id: string;
    };
    if (lock.id !== this.lockId)
      throw new Error('The runner lock changed owner.');
    writeFileSync(
      this.lockFile,
      JSON.stringify({
        pid: process.pid,
        childPid,
        id: this.lockId,
        root: this.root,
      }),
    );
  }

  private release(): void {
    if (!this.lockId) return;
    try {
      const lock = JSON.parse(readFileSync(this.lockFile, 'utf8')) as {
        id: string;
      };
      if (lock.id === this.lockId) rmSync(this.lockFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.state.error ??= `Could not release the run lock: ${(error as Error).message}`;
    } finally {
      this.lockId = undefined;
    }
  }
}
