import { spawn } from 'node:child_process';

interface AwakeProcess {
  on(event: 'error', listener: () => void): unknown;
  unref(): void;
}

type Launch = (command: string, args: string[]) => AwakeProcess;

const launch: Launch = (command, args) =>
  spawn(command, args, { detached: true, stdio: 'ignore' });

export function keepAwake(
  platform: string = process.platform,
  pid: number = process.pid,
  run: Launch = launch,
): boolean {
  if (platform !== 'darwin') {
    return false;
  }

  try {
    const child = run('caffeinate', ['-i', '-w', String(pid)]);

    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
