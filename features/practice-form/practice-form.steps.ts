import { Given, Then, When } from '@cucumber/cucumber';

import { pick, testData } from '../../test-data/test-data.ts';
import { PracticeFormPage } from './practice-form.page.ts';
import type { TestWorld } from '../../support/world.ts';

const practiceFormPage = (world: TestWorld): PracticeFormPage =>
  new PracticeFormPage(world.page);

Given(
  'the user opens the Student Registration Form page',
  async function (this: TestWorld) {
    await practiceFormPage(this).open();
  },
);

When(
  'the user fills in every field with the student data',
  async function (this: TestWorld) {
    const { student } = testData.practiceForm();

    this.log(
      `Data student: ${student.firstName} ${student.lastName} (${student.email})`,
    );
    await practiceFormPage(this).fillAllFields(student);
  },
);

When(
  'the user fills in only the required fields',
  async function (this: TestWorld) {
    await practiceFormPage(this).fillRequiredFields(
      testData.practiceForm().student,
    );
  },
);

When(
  'the user types more than 10 digits into Mobile',
  async function (this: TestWorld) {
    const { student, longMobile } = testData.practiceForm();

    await practiceFormPage(this).fillRequiredFields({
      ...student,
      mobile: longMobile.typed,
    });
  },
);

When(
  'the user fills in the required fields but with {string}',
  async function (this: TestWorld, caseName: string) {
    const data = testData.practiceForm();
    const invalid = pick(data.invalidInputs, caseName);

    this.rejectedFormField = invalid.field;
    await practiceFormPage(this).fillRequiredFieldsWith(data.student, invalid);
  },
);

When('the user clicks Submit', async function (this: TestWorld) {
  await practiceFormPage(this).submit();
});

Then(
  'the Mobile field keeps only the first 10 digits',
  async function (this: TestWorld) {
    await practiceFormPage(this).verifyFieldValue(
      'Mobile',
      testData.practiceForm().longMobile.saved,
    );
  },
);

Then(
  'the confirmation popup shows all the student data',
  async function (this: TestWorld) {
    await practiceFormPage(this).verifyConfirmation(
      testData.practiceForm().confirmation,
    );
  },
);

Then(
  'the confirmation popup shows only the required field data',
  async function (this: TestWorld) {
    await practiceFormPage(this).verifyConfirmation(
      testData.practiceForm().requiredOnlyConfirmation,
    );
  },
);

Then(
  'the confirmation popup shows those 10 Mobile digits',
  async function (this: TestWorld) {
    await practiceFormPage(this).verifyConfirmation({
      Mobile: testData.practiceForm().longMobile.saved,
    });
  },
);

Then('the form rejects that input', async function (this: TestWorld) {
  await practiceFormPage(this).verifyRejected(
    this.rejectedFormField ? [this.rejectedFormField] : [],
  );
});

Then(
  'the form rejects every empty required field',
  async function (this: TestWorld) {
    await practiceFormPage(this).verifyRejected(
      testData.practiceForm().requiredFields,
    );
  },
);
