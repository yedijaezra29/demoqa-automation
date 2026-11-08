import { Given, Then, When } from '@cucumber/cucumber';

import { pick, testData } from '../../test-data/test-data.ts';
import { ResizablePage } from './resizable.page.ts';
import type { TestWorld } from '../../support/world.ts';

const resizablePage = (world: TestWorld): ResizablePage =>
  new ResizablePage(world.page);

const sizeCase = (name: string) => pick(testData.resizable().sizes, name);

Given('the user opens the Resizable page', async function (this: TestWorld) {
  await resizablePage(this).open();
});

When(
  'the user drags the box corner to {string} pixels',
  async function (this: TestWorld, size: string) {
    this.resizeCase = size;
    await resizablePage(this).resizeTo(sizeCase(size).drag);
  },
);

Then(
  /^the box (?:has the expected size|size stops at the allowed limit)$/,
  async function (this: TestWorld) {
    await resizablePage(this).verifySize(sizeCase(this.resizeCase).expected);
  },
);
