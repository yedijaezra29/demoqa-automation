import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';

import { reasons } from '../../report/failure-message.ts';
import { catalog, scenarios, type TestNode } from './catalog.ts';
import { commandFor, inDirectory, validTagInput } from './commands.ts';
import { fileHolders, IDLE_MS } from './holders.ts';
import {
  RunReader,
  type Listener,
  type Status,
  type StepResult,
} from './messages.ts';
import { NdjsonTail } from './tail.ts';

interface Failure {
  text: string;
  item: vscode.TestItem;
  stack?: string;
}

class TestingPanel implements Listener {
  readonly controller: vscode.TestController;
  private readonly items = new Map<string, vscode.TestItem>();
  private readonly nodes = new Map<string, TestNode>();
  private readonly failures = new Map<string, Failure[]>();
  private readonly output = vscode.window.createOutputChannel('Demoqa Tests');
  private roots: TestNode[] = [];
  private reader: RunReader;
  private readonly tail: NdjsonTail;
  private run?: vscode.TestRun;
  private waiting?: vscode.TestRun;
  private terminal?: vscode.Terminal;
  private terminalBusy = false;
  private finishWaiting?: () => void;
  private readonly windows = process.platform === 'win32';
  private disposed = false;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly messages: string;
  private lastPosition = -1;
  private lastChange = Date.now();
  private nextCheck = 0;
  private checking = false;
  private stopping = false;

  constructor(
    private readonly root: string,
    context: vscode.ExtensionContext,
  ) {
    this.controller = vscode.tests.createTestController(
      `demoqa-tests:${root}`,
      'Demoqa Tests',
    );
    this.reader = new RunReader(root, this);
    this.messages = join(root, 'reports/messages.ndjson');
    this.tail = new NdjsonTail(
      this.messages,
      (event) => this.reader.accept(event),
      () => {
        this.run?.end();
        this.run = undefined;
        this.failures.clear();
        this.reader = new RunReader(root, this);
      },
    );
    this.refresh();
    this.controller.resolveHandler = () => {};
    this.controller.refreshHandler = () => this.refresh();
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, 'features/**/*.feature'),
    );
    const refresh = (): void => this.refresh();
    const profile = this.controller.createRunProfile(
      'Run',
      vscode.TestRunProfileKind.Run,
      (request, token) => this.execute(request, token),
      true,
    );
    const timer = setInterval(() => this.watch(), 300);
    context.subscriptions.push(
      this.controller,
      this.output,
      watcher,
      profile,
      watcher.onDidCreate(refresh),
      watcher.onDidChange(refresh),
      watcher.onDidDelete(refresh),
      vscode.window.onDidStartTerminalShellExecution((event) => {
        if (event.terminal === this.terminal) this.terminalBusy = true;
      }),
      vscode.window.onDidEndTerminalShellExecution((event) => {
        if (event.terminal !== this.terminal) return;
        this.terminalBusy = false;
        const expectedRun = this.run ?? this.waiting;
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          this.drain(expectedRun);
        }, 1000);
        this.timers.add(timer);
      }),
      vscode.window.onDidCloseTerminal((terminal) => {
        if (terminal !== this.terminal) return;
        this.drain(this.run ?? this.waiting);
        this.terminalBusy = false;
        this.terminal = undefined;
      }),
      {
        dispose: () => {
          this.disposed = true;
          clearInterval(timer);
          for (const timer of this.timers) clearTimeout(timer);
          this.finish();
        },
      },
    );
    this.watch();
  }

  private refresh(): void {
    try {
      const roots = catalog(this.root);
      const previous = new Map(this.items);
      this.items.clear();
      this.nodes.clear();
      const make = (node: TestNode): vscode.TestItem => {
        const item =
          previous.get(node.id) ??
          this.controller.createTestItem(
            node.id,
            node.label,
            vscode.Uri.file(join(this.root, node.file)),
          );
        item.label = node.label;
        item.range = new vscode.Range(node.line - 1, 0, node.line - 1, 0);
        item.description = node.kind === 'feature' ? node.file : undefined;
        item.canResolveChildren = false;
        this.nodes.set(node.id, node);
        this.items.set(node.id, item);
        item.children.replace(node.children.map(make));
        return item;
      };
      this.controller.items.replace(roots.map(make));
      this.roots = roots;
    } catch (error) {
      this.output.appendLine(
        `Catalog not updated: ${(error as Error).message}`,
      );
    }
  }

  runStarted(planned: string[] = []): void {
    if (planned.some((id) => !this.items.has(id))) this.refresh();
    this.run?.end();
    this.run =
      this.waiting ??
      this.controller.createTestRun(
        new vscode.TestRunRequest(),
        'Run from terminal',
        false,
      );
    this.waiting = undefined;
    this.failures.clear();
    for (const id of planned) {
      const item = this.items.get(id);
      if (item && this.nodes.get(id)?.kind === 'scenario') {
        this.run.enqueued(item);
        item.children.forEach((step) => {
          step.description = 'Waiting';
        });
      }
    }
  }

  caseStarted(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    this.run?.started(item);
    item.children.forEach((step) => {
      step.description = 'Waiting';
    });
    this.failures.delete(id);
  }

  stepFinished(result: StepResult): void {
    const scenario = this.items.get(result.scenario);
    if (!scenario || !this.run) return;
    const step = result.step ? this.items.get(result.step) : undefined;
    const item = step ?? scenario;
    const text =
      result.status === 'UNDEFINED'
        ? 'This step has no step definition'
        : result.status === 'AMBIGUOUS'
          ? 'This step matches more than one step definition'
          : reasons(result.message).join('\n');
    const failure = {
      text: result.hook ? `${result.hook}: ${text}` : text,
      item,
      stack: result.stack,
    };
    if (!['PASSED', 'SKIPPED', 'PENDING'].includes(result.status)) {
      const failures = this.failures.get(result.scenario) ?? [];
      failures.push(failure);
      this.failures.set(result.scenario, failures);
      this.run.appendOutput(
        `${scenario.label}${step ? ' › ' + step.label : ''}\r\n${failure.text.replace(/\n/g, '\r\n')}\r\n`,
      );
    }
    if (step) {
      step.description =
        result.status === 'PASSED'
          ? '✓ Passed'
          : ['SKIPPED', 'PENDING'].includes(result.status)
            ? '○ Skipped'
            : '✕ Failed';
    }
  }

  caseFinished(
    id: string,
    status: Status,
    duration: number,
    retried: boolean,
  ): void {
    const item = this.items.get(id);
    if (item && !retried)
      this.mark(item, status, duration, this.failures.get(id) ?? []);
  }

  runFinished(): void {
    this.finish();
  }

  private mark(
    item: vscode.TestItem,
    status: Status,
    duration: number,
    failures: Failure[],
  ): void {
    if (!this.run) return;
    if (status === 'PASSED') this.run.passed(item, duration);
    else if (status === 'SKIPPED' || status === 'PENDING')
      this.run.skipped(item);
    else {
      const messages = (
        failures.length
          ? failures
          : [{ text: 'Test failed without an error message', item }]
      ).map((failure) => {
        const message = new vscode.TestMessage(failure.text);
        if (failure.item.uri && failure.item.range)
          message.location = new vscode.Location(
            failure.item.uri,
            failure.item.range,
          );
        message.stackTrace = (failure.stack ?? '')
          .split('\n')
          .flatMap((line) => {
            const match =
              /(?:\(|\s)((?:\/|[A-Za-z]:\\).*?):(\d+):(\d+)\)?$/.exec(line);
            return match
              ? [
                  new vscode.TestMessageStackFrame(
                    `${basename(match[1])}:${match[2]}`,
                    vscode.Uri.file(match[1]),
                    new vscode.Position(+match[2] - 1, +match[3] - 1),
                  ),
                ]
              : [];
          });
        return message;
      });
      this.run.failed(item, messages, duration);
    }
  }

  private finish(): void {
    this.run?.end();
    this.waiting?.end();
    this.run = undefined;
    this.waiting = undefined;
    this.stopping = false;
    this.finishWaiting?.();
    this.finishWaiting = undefined;
  }

  private drain(expectedRun: vscode.TestRun | undefined): void {
    if (this.disposed || (this.run ?? this.waiting) !== expectedRun) return;
    this.tail.poll();
    if ((this.run ?? this.waiting) !== expectedRun) return;
    if (this.tail.caughtUp) this.finish();
    else {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.drain(expectedRun);
      }, 10);
      this.timers.add(timer);
    }
  }

  private watch(): void {
    this.tail.poll();
    const now = Date.now();
    if (this.tail.position !== this.lastPosition) {
      this.lastPosition = this.tail.position;
      this.lastChange = now;
    }
    const expectedRun = this.run ?? (this.stopping ? this.waiting : undefined);
    if (
      !expectedRun ||
      this.checking ||
      now - this.lastChange < IDLE_MS ||
      now < this.nextCheck
    )
      return;
    this.nextCheck = now + IDLE_MS;
    void this.closeIfDead(expectedRun);
  }

  private async closeIfDead(expectedRun: vscode.TestRun): Promise<boolean> {
    this.checking = true;
    const holders = await fileHolders(this.messages);
    this.checking = false;
    if (
      holders?.length !== 0 ||
      this.disposed ||
      (this.run ?? this.waiting) !== expectedRun
    )
      return false;
    if (!this.terminal?.shellIntegration) this.terminalBusy = false;
    this.drain(expectedRun);
    return true;
  }

  private stop(terminal: vscode.Terminal): void {
    terminal.sendText('\u0003', false);
    this.stopping = true;
    this.nextCheck = Date.now() + 1000;
  }

  private async warnBusy(): Promise<void> {
    const terminal =
      this.terminalBusy && !this.stopping ? this.terminal : undefined;
    const answer = await vscode.window.showWarningMessage(
      terminal
        ? 'A run is still going. Two runs at once write to the same reports/messages.ndjson, so wait for this one to finish.'
        : this.stopping
          ? 'The previous run is stopping. Run again once it has stopped.'
          : 'A run from another terminal is still going. Stop it there, then run again.',
      { modal: true },
      ...(terminal ? ['Stop the old run'] : []),
    );
    if (terminal && answer === 'Stop the old run') this.stop(terminal);
  }

  private async target(
    request: vscode.TestRunRequest,
  ): Promise<{ nodes: TestNode[]; tags?: string } | undefined> {
    if (request.include?.length) {
      const selected = request.include
        .map((item) =>
          this.nodes.get(item.id)?.kind === 'step' ? item.parent : item,
        )
        .filter((item): item is vscode.TestItem => Boolean(item));
      let nodes = selected.flatMap((item) => {
        const node = this.nodes.get(item.id);
        return node ? [node] : [];
      });
      if (request.exclude?.length) {
        const excluded = new Set(
          request.exclude.flatMap((item) => {
            const node = this.nodes.get(item.id);
            return node ? scenarios(node).map((item) => item.id) : [];
          }),
        );
        nodes = nodes
          .flatMap(scenarios)
          .filter((node) => !excluded.has(node.id));
      }
      return nodes.length ? { nodes } : undefined;
    }
    const options = [
      { label: 'By tag…', kind: 'tags' },
      ...this.roots.map((node) => ({
        label: node.label,
        description: node.file,
        kind: 'node',
        node,
      })),
      { label: 'All scenarios', kind: 'all' },
    ];
    const selected = await vscode.window.showQuickPick(options, {
      placeHolder: 'Pick the tests to run',
    });
    if (!selected) return undefined;
    if ('node' in selected) return { nodes: [selected.node] };
    if (selected.kind === 'tags') {
      const tags = await vscode.window.showInputBox({
        prompt: 'Cucumber tag expression',
        validateInput: (value) =>
          validTagInput(value)
            ? undefined
            : 'Use a tag expression with @ and no shell characters.',
      });
      return tags && validTagInput(tags) ? { nodes: [], tags } : undefined;
    }
    return { nodes: [], tags: '' };
  }

  private async execute(
    request: vscode.TestRunRequest,
    token: vscode.CancellationToken,
  ): Promise<void> {
    try {
      const target = await this.target(request);
      if (!target || token.isCancellationRequested) return;
      if (this.run || this.waiting || this.terminalBusy) {
        const run = this.run;
        const dead =
          run &&
          !this.waiting &&
          !this.terminalBusy &&
          !this.checking &&
          (await this.closeIfDead(run));
        if (!dead) return await this.warnBusy();
        if (this.run === run) this.finish();
      }
      if (token.isCancellationRequested) return;
      const command = commandFor(target.nodes, this.windows, target.tags);
      if (!this.terminal || this.terminal.exitStatus) {
        this.terminal = vscode.window.createTerminal({
          name: 'Demoqa Test',
          cwd: this.root,
          env: { TAGS: '' },
          shellPath: this.windows
            ? 'powershell.exe'
            : existsSync('/bin/zsh')
              ? '/bin/zsh'
              : '/bin/bash',
        });
      }
      const terminal = this.terminal;
      const line = inDirectory(
        command,
        this.root,
        terminal.shellIntegration?.cwd?.fsPath,
        this.windows,
      );
      const run = this.controller.createTestRun(request, 'Demoqa Test', false);
      this.waiting = run;
      const done = new Promise<void>((resolve) => {
        this.finishWaiting = resolve;
      });
      const cancellation = token.onCancellationRequested(() =>
        this.stop(terminal),
      );
      this.terminalBusy = true;
      terminal.show();
      terminal.sendText(line);
      try {
        await done;
      } finally {
        cancellation.dispose();
      }
    } catch (error) {
      this.finish();
      await vscode.window.showErrorMessage((error as Error).message);
    }
  }
}

export function activate(context: vscode.ExtensionContext): {
  controllers: vscode.TestController[];
} {
  const controllers: vscode.TestController[] = [];
  if (!vscode.workspace.isTrusted) return { controllers };
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (existsSync(join(folder.uri.fsPath, 'cucumber.mjs')))
      controllers.push(new TestingPanel(folder.uri.fsPath, context).controller);
  }
  return { controllers };
}
