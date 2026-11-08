import { Given, Then, When } from '@cucumber/cucumber';

import { testData } from '../../test-data/test-data.ts';
import type { DroppableTab } from './droppable.locators.ts';
import { DroppablePage } from './droppable.page.ts';
import type { TestWorld } from '../../support/world.ts';

const droppablePage = (world: TestWorld): DroppablePage =>
  new DroppablePage(world.page, world.droppableTab);

Given(
  'the user opens the {string} tab on the Droppable page',
  async function (this: TestWorld, tab: DroppableTab) {
    this.droppableTab = tab;
    await droppablePage(this).open();
  },
);

When(
  'the user drags the {string} box onto the drop target',
  async function (this: TestWorld, box: string) {
    await droppablePage(this).dragIntoDropBox(box);
  },
);

When(
  'the user drags the {string} box and drops it outside the drop target',
  async function (this: TestWorld, box: string) {
    await droppablePage(this).dragOutsideDropBox(box);
  },
);

Then('the drop target accepts the box', async function (this: TestWorld) {
  await droppablePage(this).verifyBoxAccepted(testData.droppable());
});

Then('the drop target stays empty', async function (this: TestWorld) {
  await droppablePage(this).verifyBoxNotAccepted(testData.droppable());
});
