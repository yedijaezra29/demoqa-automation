import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

export const IDLE_MS = 5000;

const LSOF = existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';

export function fileHolders(file: string): Promise<number[] | undefined> {
  return new Promise((resolve) => {
    execFile(LSOF, ['-t', '--', file], (error, stdout) => {
      if (error && typeof error.code !== 'number') return resolve(undefined);
      resolve(
        stdout
          .split(/\s+/)
          .filter(Boolean)
          .map(Number)
          .filter((pid) => pid !== process.pid),
      );
    });
  });
}
