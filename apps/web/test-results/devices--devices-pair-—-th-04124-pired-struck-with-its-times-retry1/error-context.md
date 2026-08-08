# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: devices.spec.ts >> /devices/pair — the code >> A1: a code that has run out is shown as expired, struck, with its times
- Location: e2e/devices.spec.ts:188:7

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByText(/Expires in/)
Expected: visible
Timeout: 15000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" with timeout 15000ms
  - waiting for getByText(/Expires in/)

```

```yaml
- main:
  - complementary:
    - heading "Pair a Mac or phone" [level=2]
    - paragraph: No code yet.
    - alert: A new code could not be issued.
    - button "New code"
    - paragraph: Scan it from the phone, or type it into the Mac app.
- alert
```

# Test source

```ts
  1   | import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
  2   | 
  3   | /**
  4   |  * Acceptance for DOS-pairing's web surfaces, traced to the criteria in
  5   |  * `docs/specs/spec-DOS-pairing.md` §2.
  6   |  *
  7   |  * The fleet is seeded through the API rather than through the UI, because the
  8   |  * machines being paired are Macs and phones and this is a browser. That is the
  9   |  * real shape of the feature: the web surface READS a fleet other devices join.
  10  |  */
  11  | 
  12  | const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? '3101'}`;
  13  | 
  14  | type Paired = { id: string; credential: string };
  15  | 
  16  | async function api(page: Page): Promise<APIRequestContext> {
  17  |   return page.request;
  18  | }
  19  | 
  20  | /** Give this browser a fleet of its own, exactly as a first visit would. */
  21  | async function bootstrap(page: Page): Promise<void> {
  22  |   await page.goto('/devices/pair');
  23  |   await expect(page.getByRole('heading', { name: 'Pair a Mac or phone' })).toBeVisible();
  24  |   // The panel asks for a code on mount; waiting for it is waiting for the fleet.
> 25  |   await expect(page.getByText(/Expires in/)).toBeVisible({ timeout: 15_000 });
      |                                              ^ Error: expect(locator).toBeVisible() failed
  26  | }
  27  | 
  28  | /**
  29  |  * Pair a machine into the browser's fleet.
  30  |  *
  31  |  * The code is issued through the BFF (so it lands in the browser's own fleet)
  32  |  * and redeemed directly against the API (so the machine gets its own
  33  |  * credential, which is what a real Mac would end up holding).
  34  |  */
  35  | async function pair(page: Page, name: string, kind: 'mac' | 'ios'): Promise<Paired> {
  36  |   const request = await api(page);
  37  |   const issued = await request.post('/api/pairing/codes');
  38  |   expect(issued.ok()).toBeTruthy();
  39  |   const { code } = (await issued.json()) as { code: string };
  40  | 
  41  |   const redeemed = await request.post(`${API_URL}/v1/pairing/redeem`, {
  42  |     data: { code, kind, name, installationId: `e2e-${name.replace(/\W/g, '')}-${Date.now()}` },
  43  |   });
  44  |   const body = (await redeemed.json()) as
  45  |     | { ok: true; device: { id: string }; credential: string }
  46  |     | { ok: false; message: string };
  47  |   if (!body.ok) throw new Error(`could not pair ${name}: ${body.message}`);
  48  |   return { id: body.device.id, credential: body.credential };
  49  | }
  50  | 
  51  | async function heartbeat(
  52  |   page: Page,
  53  |   device: Paired,
  54  |   beat: { keyCount: number; signedInRunners: number; runningCount: number },
  55  | ): Promise<void> {
  56  |   const request = await api(page);
  57  |   const response = await request.post(`${API_URL}/v1/devices/${device.id}/heartbeat`, {
  58  |     headers: { authorization: `Bearer ${device.credential}` },
  59  |     data: beat,
  60  |   });
  61  |   expect(response.ok()).toBeTruthy();
  62  | }
  63  | 
  64  | /** The mock's own fleet: one running Mac, one idle Mac, one asleep, one phone. */
  65  | async function seedMockFleet(page: Page): Promise<{ studio: Paired; loft: Paired; mini: Paired }> {
  66  |   await bootstrap(page);
  67  |   const studio = await pair(page, 'Studio Mac', 'mac');
  68  |   const loft = await pair(page, 'Loft MacBook Pro', 'mac');
  69  |   const mini = await pair(page, 'Mac mini (office)', 'mac');
  70  |   await pair(page, 'iPhone (Luke)', 'ios');
  71  | 
  72  |   await heartbeat(page, studio, { keyCount: 4, signedInRunners: 4, runningCount: 2 });
  73  |   await heartbeat(page, loft, { keyCount: 4, signedInRunners: 3, runningCount: 0 });
  74  |   // `mini` never beats, so it is the unreachable machine.
  75  |   return { studio, loft, mini };
  76  | }
  77  | 
  78  | test.describe('/devices — the fleet', () => {
  79  |   test('A3: an unreachable machine is listed and dimmed, never dropped', async ({ page }) => {
  80  |     await seedMockFleet(page);
  81  |     await page.goto('/devices');
  82  | 
  83  |     const mini = page.getByRole('listitem').filter({ hasText: 'Mac mini (office)' });
  84  |     // Listed…
  85  |     await expect(mini).toBeVisible();
  86  |     // …with the evidence stated rather than a blank…
  87  |     await expect(mini).toContainText('unreachable');
  88  |     // …and dimmed rather than hidden.
  89  |     await expect(mini).toHaveCSS('opacity', '0.5');
  90  | 
  91  |     // A reachable machine is not dimmed, so the assertion above is about state
  92  |     // rather than about every row looking the same.
  93  |     const studio = page.getByRole('listitem').filter({ hasText: 'Studio Mac' });
  94  |     await expect(studio).toHaveCSS('opacity', '1');
  95  |   });
  96  | 
  97  |   test('states what each machine is, in the mock’s own words', async ({ page }) => {
  98  |     await seedMockFleet(page);
  99  |     await page.goto('/devices');
  100 | 
  101 |     await expect(page.getByRole('listitem').filter({ hasText: 'Studio Mac' })).toContainText(
  102 |       /4 keys · 4 CLIs signed in · 2 running · answered \d+s ago/,
  103 |     );
  104 |     // A phone is listed by what it CAN do, not as a lesser Mac.
  105 |     await expect(page.getByRole('listitem').filter({ hasText: 'iPhone (Luke)' })).toContainText(
  106 |       /dispatches only · no keys held/,
  107 |     );
  108 |     await expect(page.getByText(/\d+ paired · \d+ can take work/)).toBeVisible();
  109 |   });
  110 | 
  111 |   test('a phone offers Unpair and no Rename; a Mac offers both', async ({ page }) => {
  112 |     await seedMockFleet(page);
  113 |     await page.goto('/devices');
  114 | 
  115 |     const phone = page.getByRole('listitem').filter({ hasText: 'iPhone (Luke)' });
  116 |     await expect(phone.getByRole('button', { name: /Unpair/ })).toBeVisible();
  117 |     await expect(phone.getByRole('button', { name: /Rename/ })).toHaveCount(0);
  118 | 
  119 |     const mini = page.getByRole('listitem').filter({ hasText: 'Mac mini (office)' });
  120 |     // An unreachable machine stays renameable: the name is ours, not the
  121 |     // machine's, so it does not need the machine to be awake.
  122 |     await expect(mini.getByRole('button', { name: /Rename/ })).toBeEnabled();
  123 |   });
  124 | });
  125 | 
```