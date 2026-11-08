import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export const READ_SIZE = 4 * 1024 * 1024;

export class NdjsonTail {
  private offset = 0;
  private tail = Buffer.alloc(0);
  private pending = '';
  private dropping = false;
  private decoder = new StringDecoder('utf8');
  private present = false;
  private size = 0;

  get caughtUp(): boolean {
    return this.offset >= this.size;
  }

  get position(): number {
    return this.offset;
  }

  constructor(
    private readonly file: string,
    private readonly receive: (event: unknown) => void,
    private readonly restarted: () => void,
    private readonly chunkSize = READ_SIZE,
  ) {}

  poll(): void {
    let fd: number | undefined;
    try {
      fd = openSync(this.file, 'r');
      const stat = fstatSync(fd);
      this.size = stat.size;
      const length = Math.min(64, this.offset);
      const previous = Buffer.alloc(length);
      readSync(fd, previous, 0, length, this.offset - length);
      if (stat.size < this.offset || !previous.equals(this.tail)) this.reset();
      this.present = true;
      const buffer = Buffer.alloc(
        Math.min(this.chunkSize, stat.size - this.offset),
      );
      const read = readSync(fd, buffer, 0, buffer.length, this.offset);
      this.offset += read;
      const tail = Buffer.alloc(Math.min(64, this.offset));
      readSync(fd, tail, 0, tail.length, this.offset - tail.length);
      this.tail = tail;
      if (read) this.consume(this.decoder.write(buffer.subarray(0, read)));
    } catch {
      if (this.present) this.reset();
      this.present = false;
      this.size = 0;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  private reset(): void {
    this.offset = 0;
    this.tail = Buffer.alloc(0);
    this.pending = '';
    this.dropping = false;
    this.decoder = new StringDecoder('utf8');
    this.restarted();
  }

  private consume(text: string): void {
    let start = 0;
    for (;;) {
      const end = text.indexOf('\n', start);
      const part = text.slice(start, end < 0 ? undefined : end);
      if (!this.dropping) {
        this.pending += part;
        if (/^\s*\{\s*"attachment"\s*:/.test(this.pending)) {
          this.pending = '';
          this.dropping = true;
        }
      }
      if (end < 0) return;
      if (!this.dropping && this.pending.trim()) {
        try {
          this.receive(JSON.parse(this.pending));
        } catch {}
      }
      this.pending = '';
      this.dropping = false;
      start = end + 1;
    }
  }
}
