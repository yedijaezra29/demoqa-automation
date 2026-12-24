import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const CODE_DIRS = [
  'tools/ui',
  'tools/report',
  'src/config',
  'test-data',
];
export const STALE_MESSAGE =
  'The runner was updated after npm run ui started. Stop it and run npm run ui again.';

const SOURCE = /\.ts$/;
const NOT_SERVED = /\.(?:test|check|fixture)\.ts$/;

export class CodeFingerprint {
  private readonly cache = new Map<
    string,
    { mtime: number; size: number; hash: string }
  >();
  private readonly initial: string;
  private current: string;
  private checkedAt: number;

  constructor(
    private readonly base: string,
    private readonly dirs: string[] = CODE_DIRS,
    private readonly interval = 5000,
    private readonly now: () => number = Date.now,
  ) {
    this.initial = this.compute();
    this.current = this.initial;
    this.checkedAt = this.now();
  }

  stale(): boolean {
    const time = this.now();
    if (time - this.checkedAt >= this.interval) {
      this.current = this.compute();
      this.checkedAt = time;
    }
    return this.current !== this.initial;
  }

  private files(dir: string, found: string[] = []): string[] {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return found;
    }
    for (const name of names) {
      const path = join(dir, name);
      let info;
      try {
        info = statSync(path);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        if (name !== 'node_modules' && name !== 'public')
          this.files(path, found);
      } else if (SOURCE.test(name) && !NOT_SERVED.test(name)) found.push(path);
    }
    return found;
  }

  private compute(): string {
    const total = createHash('sha256');
    const seen = new Set<string>();
    const paths = this.dirs
      .flatMap((dir) => this.files(join(this.base, dir)))
      .sort();
    for (const path of paths) {
      seen.add(path);
      let hash = '';
      try {
        const info = statSync(path);
        const cached = this.cache.get(path);
        if (
          cached &&
          cached.mtime === info.mtimeMs &&
          cached.size === info.size
        )
          hash = cached.hash;
        else {
          hash = createHash('sha256').update(readFileSync(path)).digest('hex');
          this.cache.set(path, {
            mtime: info.mtimeMs,
            size: info.size,
            hash,
          });
        }
      } catch {
        this.cache.delete(path);
      }
      total.update(`${relative(this.base, path)}\0${hash}\n`);
    }
    for (const path of this.cache.keys())
      if (!seen.has(path)) this.cache.delete(path);
    return total.digest('hex');
  }
}
