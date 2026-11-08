import { Given, Then, When } from '@cucumber/cucumber';

import { pick, testData } from '../../test-data/test-data.ts';
import { WebTablesPage } from './web-tables.page.ts';
import type { TestWorld } from '../../support/world.ts';

const webTablesPage = (world: TestWorld): WebTablesPage =>
  new WebTablesPage(world.page);

Given('the user opens the Web Tables page', async function (this: TestWorld) {
  const page = webTablesPage(this);

  await page.open();
  this.rowsBefore = await page.countRows();
});

Given(
  'the user adds every user from the test data',
  async function (this: TestWorld) {
    this.addedUsers = testData.webTables().users;
    this.log(
      `Read ${this.addedUsers.length} users from test-data/web-tables.json`,
    );
    await webTablesPage(this).addUsers(this.addedUsers);
  },
);

When(
  'the user searches for one of those users',
  async function (this: TestWorld) {
    await webTablesPage(this).search(testData.webTables().search.keyword);
  },
);

When(
  'the user searches for a name that is not in the table',
  async function (this: TestWorld) {
    await webTablesPage(this).search(testData.webTables().searchWithoutResult);
  },
);

When('the user deletes one user', async function (this: TestWorld) {
  await webTablesPage(this).deleteUser(testData.webTables().userToDelete);
});

When(
  'the user fills in the Add form with {string}',
  async function (this: TestWorld, caseName: string) {
    const data = testData.webTables();
    const invalid = pick(data.invalidInputs, caseName);
    const page = webTablesPage(this);

    this.rejectedUserField = invalid.field;
    await page.fillAddForm(data.newUser);
    await page.changeField(invalid.field, invalid.value);
  },
);

When(
  'the user clicks Submit on the Add form',
  async function (this: TestWorld) {
    await webTablesPage(this).submitAddForm();
  },
);

When(
  'the user clicks Submit on the Add form without filling anything in',
  async function (this: TestWorld) {
    const page = webTablesPage(this);

    await page.openAddForm();
    await page.submitAddForm();
  },
);

Then(
  'every one of those users shows in the table',
  async function (this: TestWorld) {
    await webTablesPage(this).verifyUsersShown(
      this.addedUsers,
      this.rowsBefore,
    );
  },
);

Then(
  'the table shows only the user searched for',
  async function (this: TestWorld) {
    await webTablesPage(this).verifyOnlyUserShown(
      testData.webTables().search.expectedEmail,
    );
  },
);

Then('the table shows no users', async function (this: TestWorld) {
  await webTablesPage(this).verifyNoUserShown();
});

Then('that user is gone from the table', async function (this: TestWorld) {
  await webTablesPage(this).verifyUserDeleted(
    testData.webTables().userToDelete,
    this.rowsBefore,
  );
});

Then('the Add form rejects that input', async function (this: TestWorld) {
  await webTablesPage(this).verifyAddFormRejected(
    this.rejectedUserField ? [this.rejectedUserField] : [],
    this.rowsBefore,
  );
});

Then(
  'the Add form rejects every empty field',
  async function (this: TestWorld) {
    await webTablesPage(this).verifyAllAddFieldsRejected(this.rowsBefore);
  },
);
