import { fileURLToPath } from 'node:url';

import { reportsInUse } from '../report/clean.ts';
import {
  activeCycle,
  caseIdentity,
  closeCycle,
  openCycle,
} from '../report/history.ts';
import { catalog, planRun, type Catalog } from './catalog.ts';
import { Runner } from './runner.ts';
import { uiServer } from './server.ts';
import { SuiteStore, type Suite } from './suites.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const [command = 'serve', ...rest] = process.argv.slice(2);
const withReport = !rest.includes('--no-report');
const args = rest.filter((arg) => arg !== '--no-report');

function printSuites(suites: Suite[]): void {
  console.log('Test suites:\n');
  for (const suite of suites)
    console.log(
      `  ${suite.name.padEnd(12)} ${suite.ids.length} scenario${suite.ids.length === 1 ? '' : 's'}`,
    );
  console.log('\nExample: npm run suite -- Smoke');
  console.log('Without a report: npm run suite -- Smoke --no-report');
}

function findSuite(store: SuiteStore, name: string): Suite {
  const suites = store.read();
  const suite = suites.find(
    (item) => item.name.toLowerCase() === name.toLowerCase(),
  );
  if (!suite) {
    printSuites(suites);
    throw new Error(`\nThere is no suite named "${name}".`);
  }
  for (const entry of suite.missing)
    console.warn(
      `Skipped, not found in ${entry.feature}: ${entry.name} (the title may have changed)`,
    );
  return suite;
}

function selection(source: Catalog, option?: string, value?: string): string[] {
  const store = new SuiteStore(root, () => source);
  if (option === '--feature')
    return source.cases
      .filter((item) => item.file === value)
      .map((item) => item.id);
  if (option === '--tag')
    return source.cases
      .filter((item) => value && item.tags.includes(value))
      .map((item) => item.id);
  if (option === '--suite' && value) return findSuite(store, value).ids;
  throw new Error('Use --feature <file>, --tag <@tag>, or --suite <name>.');
}

function cycle(action?: string): void {
  if (reportsInUse('reports'))
    throw new Error('Wait for the current run to finish.');
  const name = process.env.CYCLE;
  if (action === 'open') {
    const opened = openCycle(
      root,
      name,
      catalog(root).cases.map((item) =>
        caseIdentity(item.file, item.code, item.name),
      ),
      { reuse: true },
    );
    console.log(`Cycle open: ${opened.name} (${opened.scope.length} tests).`);
    return;
  }
  if (action !== 'close') throw new Error('Use cycle open or cycle close.');
  const active = activeCycle(root);
  if (!active || (name && name !== active.name))
    throw new Error(
      name ? `No active cycle is named "${name}".` : 'No cycle is open.',
    );
  closeCycle(root, active.id);
  console.log(`Cycle closed: ${active.name}.`);
}

async function run(ids: string[], dryRun: boolean): Promise<void> {
  const plan = planRun(catalog(root), ids);
  console.log(
    `${plan.cases.length} test case${plan.cases.length === 1 ? '' : 's'} in run order:`,
  );
  for (const item of plan.cases)
    console.log(`  ${item.id}  ${item.code}  ${item.name}`);
  console.log('');
  if (dryRun) return;
  const runner = new Runner(root, {
    output: (text) => process.stdout.write(text),
    withReport,
    colors:
      process.env.FORCE_COLOR === '0' || 'NO_COLOR' in process.env
        ? false
        : process.stdout.isTTY === true || Boolean(process.env.FORCE_COLOR),
  });
  runner.start(plan);
  const stop = (): void => {
    if (runner.state.phase === 'running') runner.stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  await runner.done;
  if (runner.state.error) console.error(runner.state.error);
  process.exitCode =
    runner.state.phase === 'finished' ? runner.state.exitCode : 1;
}

async function main(): Promise<void> {
  if (command === 'suite') {
    const source = catalog(root);
    const name = args.join(' ').trim();
    if (!name) return printSuites(new SuiteStore(root, () => source).read());
    console.log(`Running suite "${name}":\n`);
    return run(selection(source, '--suite', name), false);
  }
  if (command === 'run' || command === 'plan') {
    const [option, ...value] = args;
    return run(
      selection(catalog(root), option, value.join(' ')),
      command === 'plan',
    );
  }
  if (command === 'cycle') return cycle(args[0]);
  if (command !== 'serve')
    throw new Error('Commands: serve, plan, run, suite, or cycle.');
  const { server, runner } = uiServer(root);
  const port = Number(process.env.UI_PORT ?? 4317);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('UI_PORT is not a valid port.');
  server.on('error', (error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address === 'object')
      console.log(`Demoqa Tests: http://127.0.0.1:${address.port}`);
  });
  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    if (runner.state.phase === 'running') runner.stop();
    void runner.done.finally(() => {
      server.close();
      server.closeIdleConnections();
    });
  };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
  process.on('SIGHUP', close);
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
