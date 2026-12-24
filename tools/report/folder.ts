import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALL_FEATURES = 'all-features';

export const REPORT_MARKER = 'report.json';

export interface ReportMarker {
  runStart: number;
  html: string;
}

export function featureFolder(location: string): string | undefined {
  const path = location.replace(/\\/g, '/');
  return /^features\/([^/]+)\//.exec(path)?.[1];
}

export function featureFolders(root = '.'): string[] {
  const dir = join(root, 'features');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        readdirSync(join(dir, entry.name)).some((name) =>
          name.endsWith('.feature'),
        ),
    )
    .map((entry) => entry.name)
    .sort();
}

export function reportName(locations: string[], available: string[]): string {
  const used = [
    ...new Set(locations.map(featureFolder).filter(Boolean)),
  ] as string[];
  if (!used.length) return 'test-report';
  if (available.length > 1 && available.every((name) => used.includes(name)))
    return `test-report-${ALL_FEATURES}`;
  const order = (name: string) => {
    const index = available.indexOf(name);
    return index < 0 ? available.length : index;
  };
  return `test-report-${used.sort((a, b) => order(a) - order(b) || a.localeCompare(b)).join('+')}`;
}

export function localDate(time: number): string {
  const date = new Date(time || Date.now());
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export function chooseReportDir(
  reportsDir: string,
  runStart: number,
  name: string,
): { dir: string; base: string } {
  const day = join(reportsDir, localDate(runStart));
  for (let attempt = 1; ; attempt++) {
    const base = attempt === 1 ? name : `${name}-${attempt}`;
    const dir = join(day, base);
    if (!existsSync(dir)) return { dir, base };
    const marker = readMarker(dir);
    if (marker && marker.runStart === runStart) return { dir, base };
  }
}

export function readMarker(dir: string): ReportMarker | undefined {
  try {
    const value = JSON.parse(
      readFileSync(join(dir, REPORT_MARKER), 'utf8'),
    ) as ReportMarker;
    return typeof value.runStart === 'number' && typeof value.html === 'string'
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}
