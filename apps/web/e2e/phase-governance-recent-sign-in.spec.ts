/**
 * phase-governance-recent-sign-in.spec.ts
 *
 * Covers the recent sign-in requirement on an approval step (ADR-078 §4).
 *
 * Qualifies under group 1 of docs/guides/e2e-test-policy.md (auth session
 * lifecycle): the approver whose sign-in is older than the step allows is sent
 * to sign in again, and returns to the approval they were deciding. That spans
 * a real sign-out, the login page and a full-page navigation back, which no
 * layer below the browser exercises.
 *
 * Everything else — the window arithmetic, the refusal and its audit entry, the
 * certificate and test-run exemptions, the editor field — is asserted at the
 * domain, application and component layers.
 *
 * The session is minted 60 minutes old through the test-only session endpoint,
 * against a step that asks for a sign-in within 5, so the refusal does not
 * depend on how long the suite has been running. The sign-in itself is answered
 * by a stubbed response: the spec is about where the approver ends up, and the
 * suite holds no password for the seeded admin.
 */

import { test, expect } from './helpers/base';
import { requireSeedFixtures } from './helpers/seed';

const ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || 'admin@example.com';

// A cold `next dev` compiles the approvals route and the login route on first
// visit.
const ROUTE_COMPILE_TIMEOUT = 30_000;

test.describe('Approvals: signing in again for a recent sign-in requirement', () => {
  test.slow();

  test('an approver with an old sign-in is sent to sign in again and returns to the approval', async ({
    browser,
    request,
  }) => {
    const { recentSignInApprovalId } = requireSeedFixtures();

    const response = await request.post('/api/auth/test-session', {
      data: { email: ADMIN_EMAIL, signedInMinutesAgo: 60 },
    });
    expect(response.ok()).toBeTruthy();
    const { token } = (await response.json()) as { token: string };

    const context = await browser.newContext({ storageState: undefined });
    await context.addCookies([
      {
        name: 'better-auth.session_token',
        value: token,
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      },
    ]);
    const page = await context.newPage();

    await page.goto(`/approvals?decide=${recentSignInApprovalId}`);

    await expect(page.getByRole('dialog')).toBeVisible({ timeout: ROUTE_COMPILE_TIMEOUT });
    await expect(page.getByText(/signed in within the last 5 minutes/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /confirm approval/i })).toHaveCount(0);
    await page.screenshot({ path: 'screenshots/recent-sign-in-modal.png', fullPage: true });

    await page.getByTestId('sign-in-again').click();
    await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });

    // Answer the sign-in so the form takes its post-sign-in path, which is what
    // this asserts; the cookie it would set is not needed to see where it goes.
    await page.route('**/api/auth/sign-in/email', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: {} }) }),
    );
    await page.locator('#email').fill(ADMIN_EMAIL);
    await page.locator('#password').fill('not-checked-here');

    const returned = page.waitForRequest(
      (outgoing) =>
        outgoing.isNavigationRequest() &&
        outgoing.url().includes(`/approvals?decide=${recentSignInApprovalId}`),
      { timeout: 20_000 },
    );
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await returned;

    await context.close();
  });
});
