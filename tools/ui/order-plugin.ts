import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Plugin } from '@cucumber/cucumber/api';

const plugin: Plugin = {
  type: 'plugin',
  coordinator({ transform, environment }) {
    const order = JSON.parse(
      readFileSync(join(environment.cwd, 'reports/ui-order.json'), 'utf8'),
    ) as string[];
    const rank = new Map(order.map((id, index) => [id, index]));
    const id = (item: {
      pickle: { uri: string };
      location: { line: number };
    }): string =>
      `${item.pickle.uri.replace(/\\/g, '/')}:${item.location.line}`;
    transform('pickles:filter', (items) =>
      items.filter((item) => rank.has(id(item))),
    );
    transform('pickles:order', (items) =>
      items
        .map((item, index) => ({
          item,
          index,
          rank: rank.get(id(item)) ?? order.length,
        }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ item }) => item),
    );
  },
};

export default plugin;
