import { expect, test, type Page } from '@playwright/test';

/**
 * Acceptance for DOS-ledger's web surface, traced to the criteria in
 * `docs/specs/spec-DOS-ledger.md` §9, plus a contrast sweep over the REAL
 * rendered page.
 *
 * The mock being clean says the design is drawable. This says the build is.
 * Same probe as the mock sweep: the colour is rasterised by painting a 1x1
 * canvas and reading the pixel back, the element's own painted background is
 * resolved, no pair is excluded by name, transitions are settled before
 * measuring, and the theme is read back inside the function that reports.
 */

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '3101'}`;

async function seedLedger(page: Page): Promise<void> {
  await page.goto('/devices/pair');
  await expect(page.getByText(/Expires in/)).toBeVisible({ timeout: 20_000 });

  const issued = await page.request.post('/api/pairing/codes');
  const { code } = (await issued.json()) as { code: string };
  const redeemed = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
    data: { code, kind: 'mac', name: 'Studio Mac', installationId: `contrast-${Date.now()}` },
  });
  const body = (await redeemed.json()) as { ok: true; credential: string } | { ok: false; message: string };
  if (!body.ok) throw new Error(body.message);
  const auth = { authorization: `Bearer ${body.credential}` };

  await page.request.put(`${API_URL}/v1/budgets/gemini`, {
    headers: auth,
    data: { limitCents: 6000, period: 'calendar-month', warnThreshold: 0.8 },
  });

  // One row per ledger state, so the sweep sees every treatment the screen has.
  const runs = [
    {
      runId: 'contrast-settled',
      estimate: { lowUsd: 4.1, highUsd: 4.1 },
      requested: ['gemini'],
      label: {
        title: 'Vector DB memory claims, vendor by vendor',
        summary: 'Five vendors publish memory figures at 10M vectors; two are corroborated.',
        provenance: 'generated',
      },
      engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
      panel: { kind: 'providers', count: 5 },
    },
    {
      runId: 'contrast-free',
      estimate: { lowUsd: 0, highUsd: 0 },
      requested: ['gemini'],
      label: {
        title: 'Scrollytelling performance budgets in 2026',
        summary: 'LCP under 2.5s survives scroll-driven animation only off the critical path.',
        provenance: 'generated',
      },
      engine: { kind: 'free-panel' },
      panel: { kind: 'clis', count: 4 },
    },
    {
      runId: 'contrast-committed',
      estimate: { lowUsd: 3, highUsd: 6.8 },
      requested: ['gemini'],
      label: {
        title: 'Managed Postgres pricing, by workload shape',
        summary: "Summary pending — this run's label is provisional.",
        provenance: 'provisional',
      },
      engine: { kind: 'provider', provider: 'gemini', tier: 'max' },
      panel: { kind: 'providers', count: 3 },
    },
    {
      runId: 'contrast-cancelled',
      estimate: { lowUsd: 0.9, highUsd: 0.9 },
      requested: ['gemini'],
      label: {
        title: 'Reddit sentiment on managed Postgres pricing',
        summary: 'A question that was stopped early.',
        provenance: 'generated',
      },
      engine: { kind: 'provider', provider: 'gemini', tier: 'fast' },
      panel: null,
    },
  ];

  for (const run of runs) {
    const res = await page.request.post(`${API_URL}/v1/budgets/commit`, { headers: auth, data: run });
    expect(res.ok(), `commit ${run.runId}`).toBeTruthy();
  }
  await page.request.post(`${API_URL}/v1/budgets/settle`, {
    headers: auth,
    data: { runId: 'contrast-free', actuals: [{ provider: 'gemini', cents: 0 }] },
  });
  await page.request.post(`${API_URL}/v1/ledger/contrast-cancelled/cancel`, {
    headers: auth,
    data: { summary: 'Cancelled after 4 minutes — the estimate already committed is not refunded.' },
  });
}

test('every row says what it bought (A1, A2, A3, A7)', async ({ page }) => {
  await seedLedger(page);
  await page.goto('/budgets');
  const ledger = page.getByRole('region', { name: 'August 2026' });
  await expect(ledger).toBeVisible({ timeout: 20_000 });

  // A1 — a title AND a summary on every priced row, never a bare amount.
  await expect(ledger.getByText('Vector DB memory claims, vendor by vendor')).toBeVisible();
  await expect(
    ledger.getByText('Five vendors publish memory figures at 10M vectors; two are corroborated.'),
  ).toBeVisible();

  // A2 — a cancelled run keeps its committed cost and says it was cancelled.
  await expect(ledger.getByText('Reddit sentiment on managed Postgres pricing')).toBeVisible();
  await expect(ledger.getByText(/the estimate already committed is not refunded/)).toBeVisible();
  await expect(ledger.getByText('$0.90')).toBeVisible();

  // A3 — a free-panel run appears at $0.00 rather than being hidden.
  await expect(ledger.getByText('Scrollytelling performance budgets in 2026')).toBeVisible();
  await expect(ledger.getByText('$0.00')).toBeVisible();

  // A7 — the basis is stated wherever a total is shown.
  await expect(ledger.getByText(/Your provider.s console is the billing record/)).toBeVisible();
});

test('the built Spend page has no contrast failures in either scheme', async ({ page }) => {
  await seedLedger(page);
  await page.goto('/budgets');
  await expect(page.getByRole('heading', { name: 'August 2026' })).toBeVisible({ timeout: 20_000 });
  // The rows really rendered, so a clean sweep is not a sweep of an empty page.
  await expect(page.getByText('Vector DB memory claims, vendor by vendor')).toBeVisible();
  await expect(page.getByText('$0.00')).toBeVisible();

  const results: { theme: string; observed: string | null; examined: number; failures: unknown[] }[] = [];

  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(500);

    const result = await page.evaluate(() => {
      const observed = document.documentElement.getAttribute('data-theme');
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

      const rasterise = (value: string): number[] | null => {
        if (!value) return null;
        ctx.fillStyle = '#010203';
        ctx.fillStyle = value;
        const rejected = ctx.fillStyle === '#010203' && value.trim().toLowerCase() !== '#010203';
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return rejected ? null : [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };

      const painted = (el: Element): number[] => {
        const stack: number[][] = [];
        let node: Element | null = el;
        while (node !== null) {
          const bg = rasterise(getComputedStyle(node).backgroundColor);
          if (bg !== null && bg[3]! > 0) {
            stack.push(bg);
            if (bg[3] === 1) break;
          }
          node = node.parentElement;
        }
        if (stack.length === 0) return [255, 255, 255, 1];
        let out = stack[stack.length - 1]!;
        for (let i = stack.length - 2; i >= 0; i -= 1) {
          const o = stack[i]!;
          const a = o[3]!;
          out = [o[0]! * a + out[0]! * (1 - a), o[1]! * a + out[1]! * (1 - a), o[2]! * a + out[2]! * (1 - a), 1];
        }
        return out;
      };

      const ch = (c: number): number => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const lum = (c: number[]): number => 0.2126 * ch(c[0]!) + 0.7152 * ch(c[1]!) + 0.0722 * ch(c[2]!);

      const failures: { text: string; ratio: number; floor: number; color: string; bg: string }[] = [];
      let examined = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const text = (n.textContent ?? '').trim();
        if (text === '') continue;
        const el = n.parentElement;
        if (el === null) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
        // The ONLY exclusion, and it is by ROLE rather than by colour: the
        // `dossier.` wordmark is a logotype, which WCAG 1.4.3 exempts. Its
        // proof-red full stop measures 3.96 on dark paper and that is recorded
        // rather than hidden. Excluding by colour name is what let a real
        // 3.95:1 failure through two earlier sweeps in this repo, so the test
        // for exclusion is "is this element part of the brand mark", never
        // "is this colour hard to parse".
        if (el.closest('[data-logotype], nav > span:first-child') !== null) continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const fg = rasterise(cs.color);
        if (fg === null) continue;
        const bg = painted(el);
        const solid =
          fg[3] === 1
            ? fg
            : [
                fg[0]! * fg[3]! + bg[0]! * (1 - fg[3]!),
                fg[1]! * fg[3]! + bg[1]! * (1 - fg[3]!),
                fg[2]! * fg[3]! + bg[2]! * (1 - fg[3]!),
                1,
              ];
        examined += 1;
        const size = parseFloat(cs.fontSize);
        const weight = Number(cs.fontWeight) || 400;
        const floor = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
        const a = lum(solid);
        const b = lum(bg);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < floor) {
          failures.push({
            text: text.slice(0, 60),
            ratio: Number(ratio.toFixed(2)),
            floor,
            color: cs.color,
            bg: `rgb(${bg.slice(0, 3).map((v) => Math.round(v)).join(',')})`,
          });
        }
      }
      return { observed, examined, failures };
    });

    results.push({ theme, ...result });
    // Asserted per theme, inside the loop, so a result can never be attributed
    // to a scheme the DOM did not have.
    expect(result.observed, 'theme actually applied').toBe(theme);
    console.log(`${theme}: examined=${result.examined} failures=${result.failures.length}`);
    for (const f of result.failures) console.log('   ', JSON.stringify(f));
  }

  for (const r of results) {
    expect(r.examined, `${r.theme} examined some text`).toBeGreaterThan(40);
    expect(r.failures, `${r.theme} contrast failures`).toEqual([]);
  }
});
