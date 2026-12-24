import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

export const SUMMARY_SUFFIX = 'summary';

export async function generateSummaryPdf(
  html: string,
  { appendix = false, language = 'en' } = {},
): Promise<{ file: string; pages: number }> {
  const file = join(
    dirname(html),
    `${basename(html, '.html')}-${SUMMARY_SUFFIX}${appendix ? '-appendix' : ''}.pdf`,
  );
  const browser = await chromium.launch().catch((error: Error) => {
    throw new Error(
      `The summary PDF needs Playwright's Chromium. Run: npx playwright install chromium\n${error.message}`,
    );
  });

  try {
    const page = await browser.newPage();
    const url = new URL(pathToFileURL(html).href);
    url.searchParams.set('print', appendix ? 'appendix' : 'summary');
    url.searchParams.set('lang', language);
    await page.goto(url.href);
    await page.waitForFunction(() =>
      document.documentElement.hasAttribute('data-print-ready'),
    );
    await page.emulateMedia({ media: 'print' });
    const footer = await page.evaluate(
      () => document.documentElement.dataset.printFooter ?? '',
    );
    const escape = (value: string) =>
      value.replace(
        /[&<>"]/g,
        (char) =>
          ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!,
      );
    const pdf = await page.pdf({
      path: file,
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;margin:0 12mm;font:7.5pt -apple-system,'Segoe UI',sans-serif;color:#586377;display:flex;justify-content:space-between;gap:6mm"><span>${escape(footer)}</span><span>${language === 'id' ? 'Halaman' : 'Page'} <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? [])
      .length;
    return { file, pages };
  } finally {
    await browser.close();
  }
}
