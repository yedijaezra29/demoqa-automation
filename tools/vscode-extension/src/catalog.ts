import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  AstBuilder,
  GherkinClassicTokenMatcher,
  Parser,
  compile,
} from '@cucumber/gherkin';
import {
  IdGenerator,
  type GherkinDocument,
  type Scenario,
  type Step,
} from '@cucumber/messages';

export interface TestNode {
  id: string;
  kind: 'feature' | 'scenario' | 'step';
  file: string;
  line: number;
  label: string;
  name: string;
  tags: string[];
  children: TestNode[];
  featureTag?: string;
  tcTag?: string;
}

const TC = /^@[A-Z][A-Z0-9]*-\d+(_\d+)?$/;
const TAG = /^@[\w\-.]+$/;

export function parseDocument(
  document: GherkinDocument,
  file: string,
): TestNode | undefined {
  const feature = document.feature;
  if (!feature) return undefined;
  const featureTag = feature.tags
    .map((tag) => tag.name)
    .filter((tag) => TAG.test(tag))
    .at(-1);
  const node: TestNode = {
    id: file,
    kind: 'feature',
    file,
    line: feature.location.line,
    label: feature.name,
    name: feature.name,
    tags: feature.tags.map((tag) => tag.name),
    children: [],
    featureTag,
  };
  const background = feature.children.flatMap(
    (child) => child.background?.steps ?? [],
  );
  const pickles = compile(document, file, IdGenerator.incrementing());
  const scenarioNode = (
    scenario: Scenario,
    ruleSteps: Step[],
    tags: string[],
  ): TestNode[] =>
    pickles
      .filter((pickle) => pickle.astNodeIds[0] === scenario.id)
      .map((pickle) => {
        const allTags = [
          ...new Set([
            ...node.tags,
            ...tags,
            ...pickle.tags.map((tag) => tag.name),
          ]),
        ];
        const tcTag = allTags.find((tag) => TC.test(tag));
        const row = scenario.examples
          .flatMap((example) => example.tableBody)
          .find((value) => value.id === pickle.astNodeIds[1]);
        const id = `${file}:${scenario.location.line}${row ? ':' + row.location.line : ''}`;
        return {
          id,
          kind: 'scenario',
          file,
          line: scenario.location.line,
          label: `${tcTag ? tcTag.slice(1) + '  ' : ''}${pickle.name}`,
          name: pickle.name,
          tags: allTags,
          featureTag,
          tcTag,
          children: [...background, ...ruleSteps, ...scenario.steps].map(
            (step, index) => ({
              id: `${id}:${step.location.line}`,
              kind: 'step',
              file,
              line: step.location.line,
              label: `${step.keyword}${pickle.steps[index]?.text ?? step.text}`,
              name: pickle.steps[index]?.text ?? step.text,
              tags: allTags,
              children: [],
              featureTag,
              tcTag,
            }),
          ),
        };
      });
  for (const child of feature.children) {
    if (child.scenario)
      node.children.push(...scenarioNode(child.scenario, [], []));
    if (!child.rule) continue;
    const rule = child.rule;
    const tags = rule.tags.map((tag) => tag.name);
    const steps = rule.children.flatMap((item) => item.background?.steps ?? []);
    node.children.push(
      ...rule.children.flatMap((item) =>
        item.scenario ? scenarioNode(item.scenario, steps, tags) : [],
      ),
    );
  }
  return node;
}

export function parseFeature(text: string, file: string): TestNode | undefined {
  return parseDocument(
    new Parser(
      new AstBuilder(IdGenerator.incrementing()),
      new GherkinClassicTokenMatcher(),
    ).parse(text),
    file,
  );
}

export function catalog(root: string): TestNode[] {
  return readdirSync(join(root, 'features'), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.feature'))
    .map((entry) =>
      relative(root, join(entry.parentPath, entry.name)).split('\\').join('/'),
    )
    .sort()
    .flatMap((file) => {
      const feature = parseFeature(
        readFileSync(join(root, file), 'utf8'),
        file,
      );
      return feature ? [feature] : [];
    });
}

export function scenarios(node: TestNode): TestNode[] {
  return node.kind === 'scenario' ? [node] : node.children.flatMap(scenarios);
}
