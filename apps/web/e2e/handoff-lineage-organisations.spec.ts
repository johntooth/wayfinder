/**
 * handoff-lineage-organisations.spec.ts
 *
 * Handoffs (ADR-075 §6, ADR-077 §6), thread H7: the decision lineage page marks a
 * session held in another organisation, and the mark survives a page load.
 *
 * Group 4 of docs/guides/e2e-test-policy.md (navigation state across a page
 * load): the lineage is read on the server for each load, so what the page shows
 * after a reload is a different fact from what the first render showed. That a
 * viewer without access sees such a session as outcome and hashes only is covered
 * at the router (case.test.ts); the E2E admin holds oversight, who reads
 * everything, so that part cannot be asserted here.
 */

import { test, expect } from './helpers/base';
import { requireSeedFixtures } from './helpers/seed';

// CI serves the app from `next dev`, which compiles the lineage route on first visit.
const ROUTE_COMPILE_TIMEOUT = 30_000;

test.describe('Decision lineage — another organisation', () => {
  test('marks the session from another organisation, before and after a reload', async ({ page }) => {
    const { crossOrganisationApprovalId } = requireSeedFixtures();
    await page.goto(`/approvals/${crossOrganisationApprovalId}/lineage`);

    const lineage = page.getByTestId('decision-lineage');
    await expect(lineage).toBeVisible({ timeout: ROUTE_COMPILE_TIMEOUT });
    await expect(lineage.getByTestId('lineage-other-organisation')).toHaveCount(1);

    await page.reload();

    await expect(lineage).toBeVisible({ timeout: ROUTE_COMPILE_TIMEOUT });
    await expect(lineage.getByTestId('lineage-other-organisation')).toHaveCount(1);
  });
});
