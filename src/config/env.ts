try {
  process.loadEnvFile(process.env.RUNNER_ENV_FILE);
} catch {}

const browsers = ['chromium', 'firefox', 'webkit'] as const;

type BrowserName = (typeof browsers)[number];

const screenshotModes = {
  true: 'all',
  expected: 'expected',
  false: 'failure',
} as const;

type ScreenshotMode = (typeof screenshotModes)[keyof typeof screenshotModes];

function browserName(value = 'chromium'): BrowserName {
  if (!browsers.includes(value as BrowserName)) {
    throw new Error(
      `BROWSER="${value}" is not supported. Use one of: ${browsers.join(', ')}`,
    );
  }
  return value as BrowserName;
}

function screenshotMode(value = 'expected'): ScreenshotMode {
  const mode =
    screenshotModes[value.toLowerCase() as keyof typeof screenshotModes];

  if (!mode) {
    throw new Error(
      `STEP_SCREENSHOT="${value}" is not supported. Use one of: ${Object.keys(screenshotModes).join(', ')}`,
    );
  }
  return mode;
}

export const env = {
  baseUrl: process.env.BASE_URL ?? 'https://demoqa.com',
  browser: browserName(process.env.BROWSER),
  headless: (process.env.HEADLESS ?? 'true').toLowerCase() !== 'false',
  timeout: Number(process.env.DEFAULT_TIMEOUT ?? 15000),
  screenshot: screenshotMode(process.env.STEP_SCREENSHOT),
  ignoreHTTPSErrors:
    (process.env.IGNORE_HTTPS_ERRORS ?? 'false').toLowerCase() === 'true',
  isRecordingVideo:
    (process.env.RECORD_VIDEO ?? 'false').toLowerCase() === 'true',
  locale: 'en-US',
  viewport: { width: 1366, height: 900 },
};
