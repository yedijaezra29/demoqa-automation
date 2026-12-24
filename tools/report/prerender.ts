import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

export async function prerender(file: string): Promise<string> {
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() =>
      document.documentElement.hasAttribute('data-ready'),
    );

    return await page.evaluate(() => {
      if (document.querySelector('.fatal')) {
        throw new Error(document.querySelector('.fatal')?.textContent ?? '');
      }
      for (const element of document.querySelectorAll<HTMLElement>(
        '[data-file]',
      )) {
        const file = element.dataset.file ?? '';
        if (element instanceof HTMLImageElement)
          element.setAttribute('src', file);
        else if (element instanceof HTMLAnchorElement)
          element.setAttribute('href', file);
        else if (element.hasAttribute('data-shot'))
          element.setAttribute('data-shot', file);
      }
      document.documentElement.removeAttribute('data-ready');
      document.documentElement.setAttribute('data-prerendered', '');
      return `<!doctype html>\n${document.documentElement.outerHTML}`;
    });
  } finally {
    await browser.close();
  }
}
