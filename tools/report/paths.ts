import { fileURLToPath } from 'node:url';

export const REPORTS_DIR = 'reports';
export const MESSAGES_FILE = `${REPORTS_DIR}/messages.ndjson`;
export const RUN_INFO_FILE = `${REPORTS_DIR}/run-info.json`;
export const SHOTS_DIR = `${REPORTS_DIR}/shots`;
export const LATEST_REPORT_NAME = 'latest-report.json';

const source = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

export const TEMPLATE_FILE = source('./template.html');
export const RUNNER_STYLE_FILE = source('../ui/public/style.css');
