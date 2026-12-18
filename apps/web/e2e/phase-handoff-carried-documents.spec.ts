/**
 * phase-handoff-carried-documents.spec.ts
 *
 * Handoffs (ADR-075, ADR-077 §3), thread H2: a session that received a document
 * from a handoff offers it for download, and the file the browser receives is the
 * one the source session uploaded.
 *
 * Group 3 of docs/guides/e2e-test-policy.md (file upload and download): the stored
 * bytes, the route that serves them and the browser's download are different
 * facts. That a handoff copies exactly the chosen uploads, hashes the copy and
 * refuses when it cannot is covered at the use-case layer. The seeded session
 * already holds the engine's copy (seedHandoffSession), so no AI turn is driven.
 */

import { test, expect } from './helpers/base';
import { requireSeedFixtures } from './helpers/seed';

// CI serves the app from `next dev`, which compiles a route the first time it is
// visited; the chat page and the download route are both cold.
const ROUTE_COMPILE_TIMEOUT = 30_000;

test.describe('Handoff — carried documents', () => {
  test('the receiving session downloads the document its handoff carried', async ({ page }) => {
    const { handoffTargetSessionId } = requireSeedFixtures();
    await page.goto(`/chats/${handoffTargetSessionId}`);

    const link = page.getByTestId('session-upload-download');
    await expect(link).toBeVisible({ timeout: ROUTE_COMPILE_TIMEOUT });
    await expect(link).toHaveText('handoff-brief.txt');

    const download = await Promise.all([
      page.waitForEvent('download', { timeout: ROUTE_COMPILE_TIMEOUT }),
      link.click(),
    ]).then(([event]) => event);
    expect(download.suggestedFilename()).toBe('handoff-brief.txt');

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));

    expect(Buffer.concat(chunks).toString('utf8')).toBe('Brief carried from the source session by a handoff.');
  });
});
