/**
 * phase-analyse-evidence-table.spec.ts
 *
 * Analyse node (ADR-072, ADR-073), thread A5: a finished analyse step shows its
 * result card in the chat, and the evidence table downloads as a workbook.
 *
 * Group 3 of docs/guides/e2e-test-policy.md (file upload and download): the bytes
 * being right in object storage and the browser receiving them as an .xlsx are
 * different facts. What the table lists — every verdict with its evidence and
 * label, the review filter, the correction dialog — is covered at the use-case
 * and model layers, not here. The seeded session has already finished the step
 * (seedAnalyseSession), so no AI turn is driven.
 */

import { test, expect } from './helpers/base';
import { requireSeedFixtures } from './helpers/seed';

// CI serves the app from `next dev`, which compiles a route the first time it is
// visited; the chat page and the download route are both cold.
const ROUTE_COMPILE_TIMEOUT = 30_000;

test.describe('Analyse step — evidence table download', () => {
  test('the result card downloads the evidence table as an .xlsx workbook', async ({ page }) => {
    const { analyseSessionId } = requireSeedFixtures();
    await page.goto(`/chats/${analyseSessionId}`);

    const card = page.getByTestId('analyse-result-card');
    await expect(card).toBeVisible({ timeout: ROUTE_COMPILE_TIMEOUT });
    await expect(card).toContainText('2 documents analysed');

    const download = await Promise.all([
      page.waitForEvent('download', { timeout: ROUTE_COMPILE_TIMEOUT }),
      page.getByTestId('analyse-evidence-download').click(),
    ]).then(([event]) => event);
    expect(download.suggestedFilename()).toMatch(/^evidence-table-[0-9a-f]{8}\.xlsx$/);

    // A workbook is a zip whose entry names are stored uncompressed, so a file
    // that is truncated or served as something else fails these before any
    // content check would. The rows themselves are asserted in the use-case tests.
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);

    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(bytes.includes(Buffer.from('xl/worksheets/sheet1.xml'))).toBe(true);
  });
});
