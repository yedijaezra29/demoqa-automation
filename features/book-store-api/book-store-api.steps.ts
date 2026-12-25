import { Given, Then, When } from '@cucumber/cucumber';

import { pick, testData } from '../../test-data/test-data.ts';
import type { TestWorld } from '../../support/world.ts';

When('the user asks for the list of books', async function (this: TestWorld) {
  this.apiReply = await this.bookStore.listBooks();
});

Then(
  'the list has every book from the test data',
  async function (this: TestWorld) {
    await this.bookStore.verifyBooks(
      this.apiReply,
      testData.bookStoreApi().books,
    );
  },
);

When('a new user is created', async function (this: TestWorld) {
  this.apiAccount = this.bookStore.newAccount();
  this.apiReply = await this.bookStore.createUser(this.apiAccount);
});

Then('the new user has an id and no books', async function (this: TestWorld) {
  await this.bookStore.verifyNewUser(this.apiReply, this.apiAccount.userName);
});

Given('a new user without a token', async function (this: TestWorld) {
  this.apiUser = await this.bookStore.addNewUser();
});

Given('a new user with a token', async function (this: TestWorld) {
  this.apiUser = await this.bookStore.addNewUser();
  await this.bookStore.signIn(
    this.apiUser,
    testData.bookStoreApi().token.success,
  );
});

Given('the user is not authorized yet', async function (this: TestWorld) {
  await this.bookStore.verifyAuthorized(this.apiUser, false);
});

When('the user gets a token', async function (this: TestWorld) {
  await this.bookStore.signIn(
    this.apiUser,
    testData.bookStoreApi().token.success,
  );
});

Then('the user is authorized', async function (this: TestWorld) {
  await this.bookStore.verifyAuthorized(this.apiUser, true);
});

When('the user adds a book', async function (this: TestWorld) {
  const [book] = testData.bookStoreApi().collection;
  const reply = await this.bookStore.addBooks(this.apiUser, [book]);

  await this.bookStore.verifyBooksAdded(reply, [book]);
});

When('the user adds two books', async function (this: TestWorld) {
  const { collection } = testData.bookStoreApi();
  const reply = await this.bookStore.addBooks(this.apiUser, collection);

  await this.bookStore.verifyBooksAdded(reply, collection);
});

When('the user removes the first book', async function (this: TestWorld) {
  await this.bookStore.removeBook(
    this.apiUser,
    testData.bookStoreApi().collection[0],
  );
});

Then('the collection has only that book', async function (this: TestWorld) {
  const [book] = testData.bookStoreApi().collection;

  await this.bookStore.verifyCollection(this.apiUser, [book]);
});

Then(
  'the collection has only the second book',
  async function (this: TestWorld) {
    const [, book] = testData.bookStoreApi().collection;

    await this.bookStore.verifyCollection(this.apiUser, [book]);
  },
);

Then('the collection is empty', async function (this: TestWorld) {
  await this.bookStore.verifyCollection(this.apiUser, []);
});

When('the user is deleted', async function (this: TestWorld) {
  await this.bookStore.deleteUser(this.apiUser);
});

Then('the user can no longer get a token', async function (this: TestWorld) {
  await this.bookStore.verifyNoToken(
    await this.bookStore.requestToken(this.apiUser),
    testData.bookStoreApi().token.failed,
  );
});

When(
  'a user is created with a weak password',
  async function (this: TestWorld) {
    this.apiReply = await this.bookStore.createUser({
      ...this.bookStore.newAccount(),
      password: testData.bookStoreApi().weakPassword,
    });
  },
);

When('that user is created again', async function (this: TestWorld) {
  this.apiReply = await this.bookStore.createUser(this.apiUser);
});

When(
  'the user asks for a token with a wrong password',
  async function (this: TestWorld) {
    this.apiReply = await this.bookStore.requestToken({
      ...this.apiUser,
      password: testData.bookStoreApi().wrongPassword,
    });
  },
);

Then('the API gives no token', async function (this: TestWorld) {
  await this.bookStore.verifyNoToken(
    this.apiReply,
    testData.bookStoreApi().token.failed,
  );
});

When(
  'the user adds a book without the token',
  async function (this: TestWorld) {
    const [book] = testData.bookStoreApi().collection;

    this.apiReply = await this.bookStore.addBooks({ id: this.apiUser.id }, [
      book,
    ]);
  },
);

When(
  'the user adds a book with an unknown ISBN',
  async function (this: TestWorld) {
    this.apiReply = await this.bookStore.addBooks(this.apiUser, [
      testData.bookStoreApi().unknownIsbn,
    ]);
  },
);

When('the user adds that book again', async function (this: TestWorld) {
  const [book] = testData.bookStoreApi().collection;

  this.apiReply = await this.bookStore.addBooks(this.apiUser, [book]);
});

Then(
  'the API rejects the request because of {string}',
  async function (this: TestWorld, reason: string) {
    await this.bookStore.verifyRejected(
      this.apiReply,
      pick(testData.bookStoreApi().rejections, reason),
    );
  },
);
