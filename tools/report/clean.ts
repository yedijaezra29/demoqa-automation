import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const LSOF = existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';

const ARCHIVE_DIR = 'ui-runs';

const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;

const isFolder = (path: string): boolean =>
  existsSync(path) && statSync(path).isDirectory();

export interface ReportEntry {
  name: string;
  folder: boolean;
  size: number;
  modified: number;
}

/** Deletes everything in the folder, or only the generated PDF and ZIP exports. */
export function cleanReports(dir: string, all: boolean): string[] {
  const names = listReports(dir).map((entry) => entry.name);
  const files = all
    ? existsSync(dir)
      ? readdirSync(dir).filter((name) => !name.startsWith('.'))
      : []
    : names.flatMap((name) =>
        isFolder(join(dir, name)) && !name.startsWith(`${ARCHIVE_DIR}/`)
          ? readdirSync(join(dir, name))
              .filter((file) => /\.(pdf|zip)$/.test(file))
              .map((file) => `${name}/${file}`)
          : [],
      );
  for (const file of files)
    rmSync(join(dir, file), { recursive: true, force: true });
  return files;
}

export function listReports(dir: string): ReportEntry[] {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir).flatMap((name) =>
    (name === ARCHIVE_DIR || DAY_DIR.test(name)) && isFolder(join(dir, name))
      ? readdirSync(join(dir, name)).map((entry) => `${name}/${entry}`)
      : [name],
  );
  return names
    .filter((name) => !name.startsWith('.') && !name.includes('/.'))
    .map((name) => {
      const stats = statSync(join(dir, name));
      return {
        name,
        folder: stats.isDirectory(),
        size: size(join(dir, name)),
        modified: stats.mtimeMs,
      };
    })
    .sort((a, b) => b.modified - a.modified);
}

export function deleteReports(dir: string, names: unknown): string[] {
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.some((name) => typeof name !== 'string')
  )
    throw new Error('Select at least one report file.');
  const known = new Set(listReports(dir).map((entry) => entry.name));
  const missing = names.filter((name) => !known.has(name));
  if (missing.length)
    throw new Error(
      `Not in the reports folder anymore: ${missing.join(', ')}. Reload the list.`,
    );
  const unique = [...new Set(names as string[])];
  for (const name of unique)
    rmSync(join(dir, name), { recursive: true, force: true });
  return unique;
}

export function reportsInUse(dir: string): boolean {
  const file = join(dir, 'messages.ndjson');
  if (!existsSync(file) || process.platform === 'win32') return false;
  try {
    return execFileSync(LSOF, ['-t', '--', file], { encoding: 'utf8' })
      .split(/\s+/)
      .some((pid) => pid && Number(pid) !== process.pid);
  } catch {
    return false;
  }
}

function size(path: string): number {
  const stats = statSync(path);
  if (!stats.isDirectory()) return stats.size;
  return readdirSync(path).reduce(
    (total, name) => total + size(join(path, name)),
    0,
  );
}
