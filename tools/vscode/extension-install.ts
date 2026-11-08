import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

import { build } from 'esbuild';

const EXTENSION_ID = 'yedijaezra.demoqa-tests';

interface RegistryEntry {
  identifier: { id: string };
  version: string;
  location: unknown;
  relativeLocation?: string;
  metadata?: Record<string, unknown>;
}

export async function installTestingExtension(
  root: string,
  extensionRoot = join(homedir(), '.vscode/extensions'),
): Promise<string> {
  const source = join(root, 'tools/vscode-extension');
  const manifest = JSON.parse(
    readFileSync(join(source, 'package.json'), 'utf8'),
  ) as { version: string };
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version))
    throw new Error('The extension version is not valid.');
  const prefix = `${EXTENSION_ID}-`;
  const destination = join(extensionRoot, prefix + manifest.version);
  const registry = readRegistry(extensionRoot);
  await build({
    entryPoints: [join(source, 'src/extension.ts')],
    outfile: join(source, 'out/extension.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
    logLevel: 'silent',
  });
  mkdirSync(extensionRoot, { recursive: true });
  for (const entry of readdirSync(extensionRoot)) {
    if (
      entry.startsWith(prefix) &&
      /^\d+\.\d+\.\d+$/.test(entry.slice(prefix.length))
    )
      rmSync(join(extensionRoot, entry), { recursive: true, force: true });
  }
  mkdirSync(join(destination, 'out'), { recursive: true });
  copyFileSync(join(source, 'package.json'), join(destination, 'package.json'));
  copyFileSync(
    join(source, 'out/extension.js'),
    join(destination, 'out/extension.js'),
  );
  if (registry)
    writeRegistry(extensionRoot, registry, manifest.version, destination);
  clearObsolete(extensionRoot, prefix);
  return destination;
}

function readRegistry(extensionRoot: string): RegistryEntry[] | undefined {
  const file = join(extensionRoot, 'extensions.json');
  if (!existsSync(file)) return undefined;
  let entries: unknown;
  try {
    entries = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(
      `${file} is not valid JSON, so the extension was not installed. This keeps VS Code's extension list intact.`,
    );
  }
  if (!Array.isArray(entries))
    throw new Error(`${file} bukan daftar extension VS Code.`);
  return entries as RegistryEntry[];
}

function writeRegistry(
  extensionRoot: string,
  entries: RegistryEntry[],
  version: string,
  destination: string,
): void {
  const previous = entries.find(
    (entry) => entry.identifier?.id?.toLowerCase() === EXTENSION_ID,
  );
  const next: RegistryEntry = {
    identifier: { id: EXTENSION_ID },
    version,
    location: { $mid: 1, path: destination, scheme: 'file' },
    relativeLocation: basename(destination),
    metadata: { ...previous?.metadata, installedTimestamp: Date.now() },
  };
  writeAtomic(
    join(extensionRoot, 'extensions.json'),
    JSON.stringify([
      ...entries.filter(
        (entry) => entry.identifier?.id?.toLowerCase() !== EXTENSION_ID,
      ),
      next,
    ]),
  );
}

function clearObsolete(extensionRoot: string, prefix: string): void {
  const file = join(extensionRoot, '.obsolete');
  if (!existsSync(file)) return;
  let obsolete: Record<string, unknown>;
  try {
    obsolete = JSON.parse(readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    return;
  }
  const kept = Object.fromEntries(
    Object.entries(obsolete).filter(([name]) => !name.startsWith(prefix)),
  );
  if (Object.keys(kept).length !== Object.keys(obsolete).length)
    writeAtomic(file, JSON.stringify(kept));
}

function writeAtomic(file: string, content: string): void {
  const temporary = `${file}.demoqa-${process.pid}`;
  writeFileSync(temporary, content);
  renameSync(temporary, file);
}
