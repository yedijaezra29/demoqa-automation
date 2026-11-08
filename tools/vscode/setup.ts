import { spawn } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import type { Envelope } from '@cucumber/messages';

import { problemMatcher, VSCodeProblems } from '../report/vscode-problems.ts';
import { catalog } from '../ui/catalog.ts';
import { installTestingExtension } from './extension-install.ts';

interface Task {
  label: string;
  [key: string]: unknown;
}

export function installTasks(root: string): string {
  const file = join(root, '.vscode/tasks.json');
  const source = catalog(root);
  const ui = (label: string, args: string[]): Task => ({
    label: `Demoqa: ${label}`,
    type: 'process',
    command: 'node',
    args: ['--import', 'tsx', 'tools/ui/cli.ts', ...args],
    options: { cwd: '${workspaceFolder}' },
    problemMatcher: [],
  });
  const problems = (label: string, args: string[]): Task => ({
    label: `Demoqa: ${label}`,
    type: 'process',
    command: 'node',
    args: ['--import', 'tsx', 'tools/vscode/setup.ts', ...args],
    options: { cwd: '${workspaceFolder}' },
    problemMatcher,
    presentation: { reveal: 'always', panel: 'dedicated', clear: true },
    runOptions: { instanceLimit: 1 },
  });
  const additions = [
    ui('Open runner UI', ['serve']),
    ui('Run feature', ['run', '--feature', '${input:demoqa.feature}']),
    ui('Run tag', ['run', '--tag', '${input:demoqa.tag}']),
    ui('Run suite', ['suite', '${input:demoqa.suite}']),
    problems('Run tests with error markers', ['run', '${input:demoqa.tags}']),
    problems('Show errors from last run', ['problems']),
    problems('Clear error markers', ['clear']),
  ];
  const tags = [...new Set(source.cases.flatMap((item) => item.tags))].sort();
  const inputs = [
    {
      id: 'demoqa.feature',
      type: 'pickString',
      description: 'Pick a feature',
      options: [...new Set(source.cases.map((item) => item.file))],
    },
    {
      id: 'demoqa.tag',
      type: 'pickString',
      description: 'Pick a tag',
      options: tags,
    },
    {
      id: 'demoqa.suite',
      type: 'promptString',
      description: 'Suite name in test-suites.json',
      default: 'Smoke',
    },
    {
      id: 'demoqa.tags',
      type: 'promptString',
      description:
        'Cucumber tag expression, for example @webtables or @FORM-01',
      default: '@webtables',
    },
  ];
  const current = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  let prior: { version?: string; tasks?: Task[]; inputs?: { id: string }[] } =
    {};
  if (current !== undefined) {
    try {
      prior = JSON.parse(current);
    } catch {
      throw new Error(
        `${file} has comments or invalid JSON. Clean it up, then run this again.`,
      );
    }
  }
  const result = {
    ...prior,
    version: prior.version ?? '2.0.0',
    tasks: [
      ...(prior.tasks ?? []).filter(
        (entry) => !additions.some((item) => item.label === entry.label),
      ),
      ...additions,
    ],
    inputs: [
      ...(prior.inputs ?? []).filter(
        (entry) => !inputs.some((item) => item.id === entry.id),
      ),
      ...inputs,
    ],
  };
  const content = JSON.stringify(result, null, 2) + '\n';
  if (current === content) return file;
  mkdirSync(join(root, '.vscode'), { recursive: true });
  if (current !== undefined) writeFileSync(`${file}.backup`, current);
  writeFileSync(file, content);
  return file;
}

async function printProblems(root: string): Promise<void> {
  const model = new VSCodeProblems(root);
  const lines = createInterface({
    input: createReadStream(join(root, 'reports/messages.ndjson')),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    try {
      model.accept(JSON.parse(line) as Envelope);
    } catch {
      continue;
    }
  }
  for (const line of model.all()) console.log(line);
  console.log(
    'Markers come from reports/messages.ndjson. Run this task again after a terminal run finishes.',
  );
}

function runWithProblems(root: string, tags: string): void {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      './node_modules/@cucumber/cucumber/bin/cucumber-js',
      '--tags',
      tags,
    ],
    {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, TAGS: '', VSCODE_PROBLEMS: '1' },
    },
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => child.kill(signal));
  child.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 130 : 1);
  });
}

async function main(): Promise<void> {
  const root = process.cwd();
  const [command, tags] = process.argv.slice(2);
  if (command === 'clear') return;
  if (command === 'install') {
    console.log(`Tasks: ${installTasks(root)}`);
    console.log(`Extension: ${await installTestingExtension(root)}`);
    console.log(
      'Testing panel installed. Quit VS Code completely and open it again to load the new version.',
    );
    return;
  }
  if (command === 'tasks') {
    console.log(`Tasks: ${installTasks(root)}`);
    return;
  }
  if (command === 'problems') return printProblems(root);
  if (command !== 'run' || !tags?.trim())
    throw new Error('Use install, tasks, problems, clear, or run "@tag".');
  runWithProblems(root, tags);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}
