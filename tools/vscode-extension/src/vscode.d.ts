declare module 'vscode' {
  export interface Disposable {
    dispose(): unknown;
  }
  export interface Uri {
    fsPath: string;
    toString(): string;
  }
  export const Uri: { file(path: string): Uri };
  export class Position {
    constructor(line: number, character: number);
  }
  export class Range {
    constructor(
      startLine: number,
      startCharacter: number,
      endLine: number,
      endCharacter: number,
    );
  }
  export class Location {
    constructor(uri: Uri, range: Range | Position);
  }
  export class RelativePattern {
    constructor(base: Uri | string, pattern: string);
  }
  export interface TestItemCollection {
    add(item: TestItem): void;
    get(id: string): TestItem | undefined;
    forEach(callback: (item: TestItem) => void): void;
    replace(items: readonly TestItem[]): void;
  }
  export interface TestItem {
    id: string;
    label: string;
    uri?: Uri;
    range?: Range;
    description?: string;
    error?: string;
    parent?: TestItem;
    children: TestItemCollection;
    canResolveChildren: boolean;
  }
  export class TestMessage {
    constructor(message: string);
    location?: Location;
    stackTrace?: TestMessageStackFrame[];
  }
  export class TestMessageStackFrame {
    constructor(label: string, uri?: Uri, position?: Position);
  }
  export class TestRunRequest {
    constructor(include?: readonly TestItem[], exclude?: readonly TestItem[]);
    include?: readonly TestItem[];
    exclude?: readonly TestItem[];
  }
  export interface TestRun {
    enqueued(item: TestItem): void;
    started(item: TestItem): void;
    passed(item: TestItem, duration?: number): void;
    skipped(item: TestItem): void;
    failed(
      item: TestItem,
      message: TestMessage | readonly TestMessage[],
      duration?: number,
    ): void;
    appendOutput(text: string): void;
    end(): void;
  }
  export interface CancellationToken {
    onCancellationRequested(listener: () => unknown): Disposable;
    isCancellationRequested: boolean;
  }
  export interface TestController extends Disposable {
    items: TestItemCollection;
    resolveHandler?: (item?: TestItem) => void | Promise<void>;
    refreshHandler?: () => void | Promise<void>;
    createTestItem(id: string, label: string, uri?: Uri): TestItem;
    createTestRun(
      request: TestRunRequest,
      name?: string,
      persist?: boolean,
    ): TestRun;
    createRunProfile(
      label: string,
      kind: number,
      handler: (
        request: TestRunRequest,
        token: CancellationToken,
      ) => void | Promise<void>,
      isDefault?: boolean,
    ): Disposable;
  }
  export const tests: {
    createTestController(id: string, label: string): TestController;
  };
  export const TestRunProfileKind: { Run: number };
  export interface FileSystemWatcher extends Disposable {
    onDidCreate(listener: (uri: Uri) => unknown): Disposable;
    onDidChange(listener: (uri: Uri) => unknown): Disposable;
    onDidDelete(listener: (uri: Uri) => unknown): Disposable;
  }
  export interface WorkspaceFolder {
    uri: Uri;
    name: string;
  }
  export const workspace: {
    isTrusted: boolean;
    workspaceFolders?: readonly WorkspaceFolder[];
    createFileSystemWatcher(pattern: RelativePattern): FileSystemWatcher;
  };
  export interface Terminal extends Disposable {
    name: string;
    exitStatus?: { code: number | undefined };
    shellIntegration?: { cwd?: Uri };
    show(): void;
    sendText(text: string, addNewLine?: boolean): void;
  }
  export interface QuickPickItem {
    label: string;
    description?: string;
  }
  export const window: {
    createTerminal(options: {
      name: string;
      cwd: string;
      env: Record<string, string>;
      shellPath: string;
    }): Terminal;
    showQuickPick<T extends QuickPickItem>(
      items: readonly T[],
      options?: { placeHolder?: string },
    ): Promise<T | undefined>;
    showInputBox(options: {
      prompt: string;
      validateInput?: (value: string) => string | undefined;
    }): Promise<string | undefined>;
    showWarningMessage(
      message: string,
      options: { modal: boolean },
      ...items: string[]
    ): Promise<string | undefined>;
    showErrorMessage(message: string): Promise<unknown>;
    createOutputChannel(
      name: string,
    ): Disposable & { appendLine(text: string): void };
    onDidEndTerminalShellExecution(
      listener: (event: { terminal: Terminal; exitCode?: number }) => unknown,
    ): Disposable;
    onDidStartTerminalShellExecution(
      listener: (event: { terminal: Terminal }) => unknown,
    ): Disposable;
    onDidCloseTerminal(listener: (terminal: Terminal) => unknown): Disposable;
  };
  export interface ExtensionContext {
    subscriptions: Disposable[];
    extensionPath: string;
  }
}
