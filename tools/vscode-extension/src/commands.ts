import type { TestNode } from './catalog.ts';
import { scenarios } from './catalog.ts';

export function validTagInput(value: string): boolean {
  return /^[@\w\-()\s]+$/.test(value) && value.includes('@');
}

export function quote(value: string, windows: boolean): string {
  if (/[\r\n\0]/.test(value))
    throw new Error('A command value cannot contain a line break.');
  return `'${windows ? value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') : value.replace(/'/g, "'\\''")}'`;
}

export function titlePattern(value: string): string {
  return value
    .split(/(<[^>]+>)/g)
    .map((part) =>
      /^<[^>]+>$/.test(part)
        ? '.*'
        : part.replace(/[^\p{L}\p{N} _\-,:/]/gu, '.'),
    )
    .join('');
}

export function commandFor(
  nodes: TestNode[],
  windows: boolean,
  tags?: string,
): string {
  const selections = [
    ...new Map(nodes.map((node) => [node.id, node])).values(),
  ];
  const expressions = selections.map((node) => {
    const tag =
      node.kind === 'feature'
        ? node.featureTag
        : (node.tcTag ?? node.featureTag);
    if (!tag || !/^@[\w\-.]+$/.test(tag))
      throw new Error(`No tag available for ${node.label}`);
    return tag;
  });
  const expression = tags ?? [...new Set(expressions)].join(' or ');
  let command = `${windows ? 'npm.cmd' : 'npm'} run test:raw`;
  if (expression) command += ` -- --tags ${quote(expression, windows)}`;
  if (
    !tags &&
    selections.some((node) => node.kind === 'scenario' && !node.tcTag)
  ) {
    const names = selections.flatMap((node) =>
      scenarios(node).map((item) => titlePattern(item.name)),
    );
    command += ` --name ${quote(`^(?:${[...new Set(names)].join('|')})$`, windows)}`;
  }
  return command;
}

export function inDirectory(
  command: string,
  root: string,
  cwd: string | undefined,
  windows: boolean,
): string {
  if (cwd === root) return command;
  return windows
    ? `Set-Location -LiteralPath ${quote(root, true)}; ${command}`
    : `cd ${quote(root, false)} && ${command}`;
}
