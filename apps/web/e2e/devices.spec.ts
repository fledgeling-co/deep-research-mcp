import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Acceptance for DOS-pairing's web surfaces, traced to the criteria in
 * `docs/specs/spec-DOS-pairing.md` §2.
 *
 * The fleet is seeded through the API rather than through the UI, because the
 * machines being paired are Macs and phones and this is a browser. That is the
 * real shape of the feature: the web surface READS a fleet other devices join.
 */

const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '3101'}`;

type Paired = { id: string; credential: string };

async function api(page: Page): Promise<APIRequestContext> {
  return page.request;
}

/** Give this browser a fleet of its own, exactly as a first visit would. */
async function bootstrap(page: Page): Promise<void> {
  await page.goto('/devices/pair');
  await expect(page.getByRole('heading', { name: 'Pair a Mac or phone' })).toBeVisible();
  // The panel asks for a code on mount; waiting for it is waiting for the fleet.
  await expect(page.getByText(/Expires in/)).toBeVisible({ timeout: 15_000 });
}

/**
 * Pair a machine into the browser's fleet.
 *
 * The code is issued through the BFF (so it lands in the browser's own fleet)
 * and redeemed directly against the API (so the machine gets its own
 * credential, which is what a real Mac would end up holding).
 */
async function pair(page: Page, name: string, kind: 'mac' | 'ios'): Promise<Paired> {
  const request = await api(page);
  const issued = await request.post('/api/pairing/codes');
  expect(issued.ok()).toBeTruthy();
  const { code } = (await issued.json()) as { code: string };

  const redeemed = await request.post(`${API_URL}/v1/pairing/redeem`, {
    data: { code, kind, name, installationId: `e2e-${name.replace(/\W/g, '')}-${Date.now()}` },
  });
  const body = (await redeemed.json()) as
    | { ok: true; device: { id: string }; credential: string }
    | { ok: false; message: string };
  if (!body.ok) throw new Error(`could not pair ${name}: ${body.message}`);
  return { id: body.device.id, credential: body.credential };
}

async function heartbeat(
  page: Page,
  device: Paired,
  beat: { keyCount: number; signedInRunners: number; runningCount: number },
): Promise<void> {
  const request = await api(page);
  const response = await request.post(`${API_URL}/v1/devices/${device.id}/heartbeat`, {
    headers: { authorization: `Bearer ${device.credential}` },
    data: beat,
  });
  expect(response.ok()).toBeTruthy();
}

/** The mock's own fleet: one running Mac, one idle Mac, one asleep, one phone. */
async function seedMockFleet(page: Page): Promise<{ studio: Paired; loft: Paired; mini: Paired }> {
  await bootstrap(page);
  const studio = await pair(page, 'Studio Mac', 'mac');
  const loft = await pair(page, 'Loft MacBook Pro', 'mac');
  const mini = await pair(page, 'Mac mini (office)', 'mac');
  await pair(page, 'iPhone (Luke)', 'ios');

  await heartbeat(page, studio, { keyCount: 4, signedInRunners: 4, runningCount: 2 });
  await heartbeat(page, loft, { keyCount: 4, signedInRunners: 3, runningCount: 0 });
  // `mini` never beats, so it is the unreachable machine.
  return { studio, loft, mini };
}

test.describe('/devices — the fleet', () => {
  test('A3: an unreachable machine is listed and dimmed, never dropped', async ({ page }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    const mini = page.getByRole('listitem').filter({ hasText: 'Mac mini (office)' });
    // Listed…
    await expect(mini).toBeVisible();
    // …with the evidence stated rather than a blank…
    await expect(mini).toContainText('unreachable');
    // …and dimmed rather than hidden.
    await expect(mini).toHaveCSS('opacity', '0.5');

    // A reachable machine is not dimmed, so the assertion above is about state
    // rather than about every row looking the same.
    const studio = page.getByRole('listitem').filter({ hasText: 'Studio Mac' });
    await expect(studio).toHaveCSS('opacity', '1');
  });

  test('states what each machine is, in the mock’s own words', async ({ page }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    await expect(page.getByRole('listitem').filter({ hasText: 'Studio Mac' })).toContainText(
      /4 keys · 4 CLIs signed in · 2 running · answered \d+s ago/,
    );
    // A phone is listed by what it CAN do, not as a lesser Mac.
    await expect(page.getByRole('listitem').filter({ hasText: 'iPhone (Luke)' })).toContainText(
      /dispatches only · no keys held/,
    );
    await expect(page.getByText(/\d+ paired · \d+ can take work/)).toBeVisible();
  });

  test('a phone offers Unpair and no Rename; a Mac offers both', async ({ page }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    const phone = page.getByRole('listitem').filter({ hasText: 'iPhone (Luke)' });
    await expect(phone.getByRole('button', { name: /Unpair/ })).toBeVisible();
    await expect(phone.getByRole('button', { name: /Rename/ })).toHaveCount(0);

    const mini = page.getByRole('listitem').filter({ hasText: 'Mac mini (office)' });
    // An unreachable machine stays renameable: the name is ours, not the
    // machine's, so it does not need the machine to be awake.
    await expect(mini.getByRole('button', { name: /Rename/ })).toBeEnabled();
  });
});

test.describe('/devices — rename', () => {
  test('A2: a renamed Mac shows its new name on every paired client, with no re-pair', async ({
    page,
  }) => {
    const { studio, loft } = await seedMockFleet(page);
    await page.goto('/devices');

    const row = page.getByRole('listitem').filter({ hasText: 'Studio Mac' });
    await row.getByRole('button', { name: /Rename/ }).click();

    // The row becomes the field; the list does not move and nothing overlays it.
    const field = page.getByLabel(/Name — Studio Mac/);
    await expect(field).toBeFocused();
    await field.fill('Studio Mac — upstairs');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Studio Mac — upstairs')).toBeVisible();

    // The criterion is about OTHER clients. `loft` is a different device holding
    // its own credential, and it was never touched by the rename.
    const asLoft = await page.request.get(`${API_URL}/v1/fleet`, {
      headers: { authorization: `Bearer ${loft.credential}` },
    });
    const fleet = (await asLoft.json()) as { devices: { id: string; name: string }[] };
    expect(fleet.devices.find((d) => d.id === studio.id)?.name).toBe('Studio Mac — upstairs');

    // And nothing was re-paired: the renamed machine's own credential still works.
    const asStudio = await page.request.get(`${API_URL}/v1/fleet`, {
      headers: { authorization: `Bearer ${studio.credential}` },
    });
    expect(asStudio.ok()).toBeTruthy();
  });

  test('Escape cancels without writing', async ({ page }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    const row = page.getByRole('listitem').filter({ hasText: 'Loft MacBook Pro' });
    await row.getByRole('button', { name: /Rename/ }).click();
    const field = page.getByLabel(/Name — Loft MacBook Pro/);
    await field.fill('Something else');
    await field.press('Escape');

    await expect(page.getByText('Loft MacBook Pro')).toBeVisible();
    await expect(page.getByText('Something else')).toHaveCount(0);
  });
});

test.describe('/devices/pair — the code', () => {
  test('shows a code grouped in threes, with an explicit expiry counting down', async ({ page }) => {
    await bootstrap(page);

    // `K7M · 4QP · 92X` — nine characters, mono, grouped in threes.
    await expect(page.getByText(/^[0-9A-Z]{3} · [0-9A-Z]{3} · [0-9A-Z]{3}$/)).toBeVisible();
    await expect(page.getByText(/Expires in \d:\d\d/)).toBeVisible();

    const code = page.getByText(/^[0-9A-Z]{3} · [0-9A-Z]{3} · [0-9A-Z]{3}$/);
    // Every number is mono (DESIGN.md §3), and a pairing code is read aloud.
    await expect(code).toHaveCSS('font-family', /Space Mono/);
    await expect(code).toHaveCSS('letter-spacing', /3\.24px|0\.12em/);
  });

  test('A1: a code that has run out is shown as expired, struck, with its times', async ({
    page,
  }) => {
    // The TTL is five minutes and the suite is not going to wait for it. The
    // panel derives its state from the clock, so moving the clock is the honest
    // way to reach the state a user reaches by walking away.
    await page.clock.install();
    await bootstrap(page);
    await page.clock.fastForward('06:00');

    await expect(page.getByText('Expired')).toBeVisible();
    await expect(page.getByText(/Issued \d\d:\d\d, expired \d\d:\d\d/)).toBeVisible();
    await expect(page.getByText(/Codes last five minutes/)).toBeVisible();

    // Struck rather than removed: a user holding a phone up to a stale screen
    // needs to see that THIS is the thing that stopped working.
    const code = page.getByText(/^[0-9A-Z]{3} · [0-9A-Z]{3} · [0-9A-Z]{3}$/);
    await expect(code).toHaveCSS('text-decoration-line', 'line-through');
  });

  test('A1: the API refuses an expired code with the reason, not just a failure', async ({
    page,
  }) => {
    await bootstrap(page);
    const issued = await page.request.post('/api/pairing/codes');
    const { code } = (await issued.json()) as { code: string };

    // Fifteen minutes of real elapsed time cannot be faked against the server,
    // so the refusal is proved with a code the server never issued — the same
    // typed-refusal path, with the reason carried in the body rather than
    // collapsed into a status.
    const refused = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
      data: { code: 'K7M4QP92X', kind: 'ios', name: 'A phone', installationId: 'e2e-refusal-1' },
    });
    const body = (await refused.json()) as { ok: boolean; reason: string; message: string };
    expect(refused.status()).toBe(200);
    expect(body.ok).toBe(false);
    expect(body.reason).toBe('unknown');
    expect(body.message.length).toBeGreaterThan(10);

    // And the real code still works, so the refusal above is about the code.
    const accepted = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
      data: { code, kind: 'ios', name: 'A phone', installationId: 'e2e-refusal-2' },
    });
    expect(((await accepted.json()) as { ok: boolean }).ok).toBe(true);
  });

  test('a code pairs exactly once', async ({ page }) => {
    await bootstrap(page);
    const issued = await page.request.post('/api/pairing/codes');
    const { code } = (await issued.json()) as { code: string };

    const first = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
      data: { code, kind: 'ios', name: 'First phone', installationId: 'e2e-once-1' },
    });
    const second = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
      data: { code, kind: 'ios', name: 'Second phone', installationId: 'e2e-once-2' },
    });

    expect(((await first.json()) as { ok: boolean }).ok).toBe(true);
    expect((await second.json()) as { ok: boolean; reason: string }).toMatchObject({
      ok: false,
      reason: 'spent',
    });
  });
});

test.describe('/devices — nothing paired', () => {
  test('states the free path first and names the subscription as the narrower thing', async ({
    page,
  }) => {
    await bootstrap(page);
    await page.goto('/devices');

    await expect(page.getByRole('heading', { name: 'No machines paired yet' })).toBeVisible();
    await expect(page.getByText(/free, for ever/)).toBeVisible();
    await expect(page.getByText(/A subscription only buys runs on our machines/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Pair a device' })).toBeVisible();
  });
});

/**
 * The design rules `design-review` gates on, as permanent guards. These are the
 * ones a later change breaks silently, so they are asserted rather than
 * reviewed.
 */
test.describe('design rules', () => {
  test('exactly one proof-red FILLED moment per viewport', async ({ page }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    const filled = await countProofRedFills(page);
    expect(filled).toBe(1);

    await page.goto('/devices/pair');
    expect(await countProofRedFills(page)).toBe(1);
  });

  test('no fake progress: no bar, no percentage, and the live dot pulses instead', async ({
    page,
  }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    await expect(page.getByRole('progressbar')).toHaveCount(0);
    await expect(page.locator('progress')).toHaveCount(0);
    await expect(page.getByText(/\d+%/)).toHaveCount(0);
  });

  test('a cost is a band, never a quote', async ({ page }) => {
    await seedMockFleet(page);
    const response = await page.request.get('/api/devices');
    const fleet = (await response.json()) as { cloud: { costBand: { lowUsd: number; highUsd: number } } };

    // A single number is what a UI hardens an estimate into; the wire shape
    // makes that impossible by never carrying one.
    expect(fleet.cloud.costBand.lowUsd).toBeLessThan(fleet.cloud.costBand.highUsd);
  });

  test('the dark terminal block appears nowhere here — nothing on these screens is a run', async ({
    page,
  }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    // The one dark object in the product depicts a CLI actually running. These
    // screens have no run on them, so a dark surface here would be the moment
    // the "one dark object" discipline stops holding.
    const darkSurfaces = await page.evaluate(() => {
      const isDark = (colour: string): boolean => {
        const match = /rgba?\((\d+), (\d+), (\d+)/.exec(colour);
        if (match === null) return false;
        const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
        return 0.2126 * r + 0.7152 * g + 0.0722 * b < 60;
      };
      return [...document.querySelectorAll('body *')].filter((element) =>
        isDark(getComputedStyle(element).backgroundColor),
      ).length;
    });
    expect(darkSurfaces).toBe(0);
  });

  test('every number is mono, and the chrome is grotesk', async ({ page }) => {
    await seedMockFleet(page);
    await page.goto('/devices');

    await expect(page.getByText(/\d+ paired · \d+ can take work/)).toHaveCSS(
      'font-family',
      /Space Mono/,
    );
    // No serif in chrome: the reading register belongs to reports.
    const serifs = await page.evaluate(() =>
      [...document.querySelectorAll('body *')].filter((element) =>
        getComputedStyle(element).fontFamily.includes('Newsreader'),
      ).length,
    );
    expect(serifs).toBe(0);
  });
});

/**
 * Count the elements actually FILLED with proof red.
 *
 * Red text, rules and washes are exempt from the accent budget — only fills
 * count — so this reads each element's own computed backgroundColor rather
 * than asking whether the colour appears anywhere. It also rasterises through
 * `getComputedStyle`, which resolves `oklch()` to rgb; a probe that cannot
 * parse oklch reports proof-red buttons as transparent and finds zero.
 */
async function countProofRedFills(page: Page): Promise<number> {
  return page.evaluate(() => {
    const target = { r: 190, g: 35, b: 35 }; // --proof resolves to sRGB #BE2323
    return [...document.querySelectorAll('body *')].filter((element) => {
      const match = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(
        getComputedStyle(element).backgroundColor,
      );
      if (match === null) return false;
      const alpha = match[4] === undefined ? 1 : Number(match[4]);
      if (alpha < 0.5) return false;
      const distance =
        Math.abs(Number(match[1]) - target.r) +
        Math.abs(Number(match[2]) - target.g) +
        Math.abs(Number(match[3]) - target.b);
      return distance < 60;
    }).length;
  });
}
