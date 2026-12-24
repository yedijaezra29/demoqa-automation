import type { GherkinDocument } from '@cucumber/messages';

const TC_TAG = /^@[A-Z][A-Z0-9]*-\d+(_\d+)?$/;

export function testCaseCode(tags: readonly string[]): string | undefined {
  return tags.find((tag) => TC_TAG.test(tag))?.slice(1);
}

function splitCode(code: string) {
  const match = /^(.*?)(\d+)$/.exec(code);
  return {
    prefix: match?.[1] ?? code,
    digits: match?.[2] ?? '',
    number: match ? Number(match[2]) : NaN,
  };
}

/** Joins consecutive codes into ranges: FORM-01, FORM-02, FORM-03 becomes FORM-01..03. */
export function compactCodes(codes: readonly string[]): string {
  const unique = [...new Set(codes)].sort(
    (a, b) => splitCode(a).number - splitCode(b).number,
  );
  const ranges: string[][] = [];
  for (const code of unique) {
    const range = ranges.at(-1);
    const previous = range && splitCode(range.at(-1)!);
    const current = splitCode(code);
    if (
      previous &&
      current.prefix === previous.prefix &&
      current.number === previous.number + 1 &&
      current.digits.length === previous.digits.length
    )
      range.push(code);
    else ranges.push([code]);
  }
  return ranges
    .map((range) =>
      range.length === 1
        ? range[0]
        : `${range[0]}..${splitCode(range.at(-1)!).digits}`,
    )
    .join(', ');
}

export function nodeLines(
  document: Pick<GherkinDocument, 'feature'>,
): Map<string, { line: number }> {
  const lines = new Map<string, { line: number }>();
  const scenarios = (document.feature?.children ?? []).flatMap((child) => [
    child.scenario,
    ...(child.rule?.children.map((ruleChild) => ruleChild.scenario) ?? []),
  ]);
  for (const scenario of scenarios) {
    if (!scenario) continue;
    lines.set(scenario.id, scenario.location);
    for (const row of scenario.examples.flatMap((item) => item.tableBody))
      lines.set(row.id, row.location);
  }
  return lines;
}
