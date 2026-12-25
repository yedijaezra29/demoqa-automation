import { readFileSync } from 'node:fs';

import type { DroppableTab } from '../features/droppable/droppable.locators.ts';
import type { FormField } from '../features/practice-form/practice-form.locators.ts';
import type { UserField } from '../features/web-tables/web-tables.locators.ts';
import { dataPath, type DataSet } from './data-files.ts';

export interface User {
  firstName: string;
  lastName: string;
  email: string;
  age: string;
  salary: string;
  department: string;
}

interface WebTablesData {
  users: User[];
  newUser: User;
  search: { keyword: string; expectedEmail: string };
  searchWithoutResult: string;
  userToDelete: string;
  invalidInputs: Record<string, { field: UserField; value: string }>;
}

export interface DroppableData {
  acceptedText: string;
  emptyText: Record<DroppableTab, string>;
}

export interface Size {
  width: number;
  height: number;
}

interface ResizableData {
  sizes: Record<string, { drag: Size; expected: Size }>;
}

export interface Student {
  firstName: string;
  lastName: string;
  email: string;
  gender: string;
  mobile: string;
  dateOfBirth: { day: number; month: string; year: number };
  subjects: string[];
  hobbies: string[];
  picture: string;
  address: string;
  state: string;
  city: string;
}

export type RequiredField = FormField | 'Gender';

export interface InvalidInput {
  field: RequiredField;
  value?: string;
}

interface PracticeFormData {
  student: Student;
  confirmation: Record<string, string>;
  requiredOnlyConfirmation: Record<string, string>;
  longMobile: { typed: string; saved: string };
  requiredFields: RequiredField[];
  invalidInputs: Record<string, InvalidInput>;
}

export interface Book {
  isbn: string;
  title: string;
}

export interface TokenResult {
  status: string;
  result: string;
}

export interface Rejection {
  status: number;
  code: string;
  message: string;
}

interface BookStoreApiData {
  books: Book[];
  collection: string[];
  unknownIsbn: string;
  weakPassword: string;
  wrongPassword: string;
  token: { success: TokenResult; failed: TokenResult };
  rejections: Record<string, Rejection>;
}

function readJson<T>(name: DataSet): T {
  return JSON.parse(readFileSync(dataPath(name), 'utf8')) as T;
}

export const testData = {
  webTables: (): WebTablesData => readJson('web-tables'),
  droppable: (): DroppableData => readJson('droppable'),
  resizable: (): ResizableData => readJson('resizable'),
  practiceForm: (): PracticeFormData => readJson('practice-form'),
  bookStoreApi: (): BookStoreApiData => readJson('book-store-api'),
};

export function pick<T>(cases: Record<string, T>, name: string): T {
  const found = cases[name];

  if (!found) {
    throw new Error(
      `Case "${name}" is not in the test data. Options: ${Object.keys(cases).join(', ')}`,
    );
  }
  return found;
}
