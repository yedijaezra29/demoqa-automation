import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { IFilterablePickle, Plugin } from '@cucumber/cucumber/api';

import type { Case } from './catalog.ts';

function caseId({ pickle, location }: IFilterablePickle): string {
  return `${pickle.uri.replace(/\\/g, '/')}:${location.line}`;
}

function caseSignature(name: string, tags: string[], steps: string[]): string {
  return JSON.stringify([name, [...tags].sort(), steps]);
}

const plugin: Plugin = {
  type: 'plugin',
  coordinator({ transform, environment }) {
    const order = JSON.parse(
      readFileSync(join(environment.cwd, 'reports/ui-order.json'), 'utf8'),
    ) as string[];
    const rank = new Map(order.map((id, index) => [id, index]));
    const reviewed = environment.env.RUNNER_REVIEWED_CASES;
    const signatures = reviewed
      ? new Map(
          (JSON.parse(readFileSync(reviewed, 'utf8')) as Case[]).map((item) => [
            item.id,
            caseSignature(item.name, item.tags, item.steps),
          ]),
        )
      : undefined;
    transform('pickles:filter', (items) => {
      const selected = items.filter((item) => rank.has(caseId(item)));
      if (
        signatures &&
        (selected.length !== signatures.size ||
          selected.some((item) => {
            const { pickle } = item;
            return (
              signatures.get(caseId(item)) !==
              caseSignature(
                pickle.name,
                pickle.tags.map((tag) => tag.name),
                pickle.steps.map((step) => step.text),
              )
            );
          }))
      )
        throw new Error('The selected tests changed. Review the run again.');
      return selected;
    });
    transform('pickles:order', (items) =>
      items
        .map((item, index) => ({
          item,
          index,
          rank: rank.get(caseId(item)) ?? order.length,
        }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ item }) => item),
    );
  },
};

export default plugin;
