import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { generateSummaryPdf } from './summary-pdf.ts';
import type { ReportPayload } from './payload.ts';
import { DATA_FILE } from './writer.ts';

function shareData(
  source: string,
  target: string,
  language: 'id' | 'en',
): void {
  const prefix = 'window.RUN_REPORT = ';
  const raw = readFileSync(source, 'utf8').trim();
  if (!raw.startsWith(prefix) || !raw.endsWith(';'))
    throw new Error('The report data file has an unsupported format.');
  const data = JSON.parse(raw.slice(prefix.length, -1)) as ReportPayload;
  data.language = language;
  writeFileSync(target, `${prefix}${JSON.stringify(data)};\n`);
}

export async function zipReport(
  html: string,
  language = 'en',
): Promise<string> {
  const dir = dirname(html);
  const name = basename(html);
  const output = resolve(dir, `${basename(name, '.html')}.zip`);
  const temporary = `${output}.${randomUUID()}.zip`;
  const staging = mkdtempSync(join(tmpdir(), 'demoqa-report-zip-'));
  try {
    copyFileSync(html, join(staging, name));
    shareData(
      join(dir, DATA_FILE),
      join(staging, DATA_FILE),
      language === 'id' ? 'id' : 'en',
    );
    const paths = [name, DATA_FILE];
    const shots = join(dir, 'shots');
    if (existsSync(shots) && lstatSync(shots).isDirectory()) {
      cpSync(shots, join(staging, 'shots'), {
        recursive: true,
        filter: (file) => {
          const stat = lstatSync(file);
          return (
            stat.isDirectory() ||
            (stat.isFile() && /\.(?:png|jpe?g|webp|svg)$/i.test(file))
          );
        },
      });
      paths.push('shots');
    }
    const { file } = await generateSummaryPdf(join(staging, name), {
      language,
    });
    paths.push(basename(file));
    if (process.platform === 'win32') {
      await promisify(execFile)(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Compress-Archive -Path * -DestinationPath $env:REPORT_ZIP_FILE',
        ],
        { cwd: staging, env: { ...process.env, REPORT_ZIP_FILE: temporary } },
      );
    } else {
      await promisify(execFile)('zip', ['-qr', temporary, ...paths], {
        cwd: staging,
      });
    }
    renameSync(temporary, output);
    return output;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(temporary, { force: true });
  }
}
