export const DATA_FILES = {
  'web-tables': { file: 'test-data/web-tables.json', env: 'WEB_TABLES_DATA' },
  droppable: { file: 'test-data/droppable.json', env: 'DROPPABLE_DATA' },
  resizable: { file: 'test-data/resizable.json', env: 'RESIZABLE_DATA' },
  'practice-form': {
    file: 'test-data/practice-form.json',
    env: 'PRACTICE_FORM_DATA',
  },
  'book-store-api': {
    file: 'test-data/book-store-api.json',
    env: 'BOOK_STORE_API_DATA',
  },
} as const;

export type DataSet = keyof typeof DATA_FILES;

export const DATA_SETS = Object.keys(DATA_FILES) as DataSet[];

/** The path a run reads, which the runner UI points at a temporary copy. */
export function dataPath(name: DataSet, env = process.env): string {
  const { file, env: variable } = DATA_FILES[name];
  return env[variable] || file;
}
