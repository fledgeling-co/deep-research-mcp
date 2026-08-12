import { test, expect } from '@playwright/test';
import { HEADLINE } from '../app/landing-copy';

// Assert real content, not just "it rendered" (BP §15).
//
// This test asserted `getByRole('heading', { name: 'Dossier' })` until
// `DOS-e2e-worktree-env` ran the suite. That heading belonged to the placeholder
// page; `bc4c87a` ("Build the landing page") replaced it with the real headline
// and did not update this file, so the assertion had been wrong ever since —
// and `pnpm gate` was green over it the whole time, because Playwright is not
// in the gate. That is the SECOND instance of the same defect class in this
// suite, after `fleet-link.spec.ts` asserting a response shape that had moved.
// Root CLAUDE.md carries the rule that follows from the pair.
//
// The headline is imported rather than repeated, so a copy change updates the
// page and this assertion together. What is proved here is that the route
// renders its real `h1` — the copy itself is pinned by `app/landing.test.tsx`.
test('home renders the landing headline', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toBeVisible();
});

test('home names the product in its document title', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Dossier/);
});
