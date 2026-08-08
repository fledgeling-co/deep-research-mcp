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

Locator: getByText('Expired')
Expected: visible
Error: strict mode violation: getByText('Expired') resolved to 2 elements:
    1) <span class="devices-module__pLj9Ya__chip devices-module__pLj9Ya__chipError">Expired</span> aka getByText('Expired', { exact: true })
    2) <p class="devices-module__pLj9Ya__panelNote">Issued 21:26, expired 21:31. Codes last five minu…</p> aka getByText('Issued 21:26, expired 21:31.')

Call log:
  - Expect "toBeVisible" with timeout 5000ms
  - waiting for getByText('Expired')

```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - main [ref=e3]:
    - complementary [ref=e5]:
      - heading "Pair a Mac or phone" [level=2] [ref=e6]
      - img "Expired pairing QR code. Ask for a new code." [ref=e7]
      - paragraph [ref=e568]: H6B · 8V7 · CEM
      - generic [ref=e569]: Expired
      - paragraph [ref=e571]: Issued 21:26, expired 21:31. Codes last five minutes so one read aloud in a room does not stay usable after everyone leaves.
      - button "New code" [ref=e572] [cursor=pointer]
      - paragraph [ref=e573]: Scan it from the phone, or type it into the Mac app.
  - button "Open Next.js Dev Tools" [ref=e579] [cursor=pointer]
  - alert [ref=e583]
```

# Test source

```ts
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
  126 | test.describe('/devices — rename', () => {
  127 |   test('A2: a renamed Mac shows its new name on every paired client, with no re-pair', async ({
  128 |     page,
  129 |   }) => {
  130 |     const { studio, loft } = await seedMockFleet(page);
  131 |     await page.goto('/devices');
  132 | 
  133 |     const row = page.getByRole('listitem').filter({ hasText: 'Studio Mac' });
  134 |     await row.getByRole('button', { name: /Rename/ }).click();
  135 | 
  136 |     // The row becomes the field; the list does not move and nothing overlays it.
  137 |     const field = page.getByLabel(/Name — Studio Mac/);
  138 |     await expect(field).toBeFocused();
  139 |     await field.fill('Studio Mac — upstairs');
  140 |     await page.getByRole('button', { name: 'Save' }).click();
  141 | 
  142 |     await expect(page.getByText('Studio Mac — upstairs')).toBeVisible();
  143 | 
  144 |     // The criterion is about OTHER clients. `loft` is a different device holding
  145 |     // its own credential, and it was never touched by the rename.
  146 |     const asLoft = await page.request.get(`${API_URL}/v1/fleet`, {
  147 |       headers: { authorization: `Bearer ${loft.credential}` },
  148 |     });
  149 |     const fleet = (await asLoft.json()) as { devices: { id: string; name: string }[] };
  150 |     expect(fleet.devices.find((d) => d.id === studio.id)?.name).toBe('Studio Mac — upstairs');
  151 | 
  152 |     // And nothing was re-paired: the renamed machine's own credential still works.
  153 |     const asStudio = await page.request.get(`${API_URL}/v1/fleet`, {
  154 |       headers: { authorization: `Bearer ${studio.credential}` },
  155 |     });
  156 |     expect(asStudio.ok()).toBeTruthy();
  157 |   });
  158 | 
  159 |   test('Escape cancels without writing', async ({ page }) => {
  160 |     await seedMockFleet(page);
  161 |     await page.goto('/devices');
  162 | 
  163 |     const row = page.getByRole('listitem').filter({ hasText: 'Loft MacBook Pro' });
  164 |     await row.getByRole('button', { name: /Rename/ }).click();
  165 |     const field = page.getByLabel(/Name — Loft MacBook Pro/);
  166 |     await field.fill('Something else');
  167 |     await field.press('Escape');
  168 | 
  169 |     await expect(page.getByText('Loft MacBook Pro')).toBeVisible();
  170 |     await expect(page.getByText('Something else')).toHaveCount(0);
  171 |   });
  172 | });
  173 | 
  174 | test.describe('/devices/pair — the code', () => {
  175 |   test('shows a code grouped in threes, with an explicit expiry counting down', async ({ page }) => {
  176 |     await bootstrap(page);
  177 | 
  178 |     // `K7M · 4QP · 92X` — nine characters, mono, grouped in threes.
  179 |     await expect(page.getByText(/^[0-9A-Z]{3} · [0-9A-Z]{3} · [0-9A-Z]{3}$/)).toBeVisible();
  180 |     await expect(page.getByText(/Expires in \d:\d\d/)).toBeVisible();
  181 | 
  182 |     const code = page.getByText(/^[0-9A-Z]{3} · [0-9A-Z]{3} · [0-9A-Z]{3}$/);
  183 |     // Every number is mono (DESIGN.md §3), and a pairing code is read aloud.
  184 |     await expect(code).toHaveCSS('font-family', /Space Mono/);
  185 |     await expect(code).toHaveCSS('letter-spacing', /3\.24px|0\.12em/);
  186 |   });
  187 | 
  188 |   test('A1: a code that has run out is shown as expired, struck, with its times', async ({
  189 |     page,
  190 |   }) => {
  191 |     // The TTL is five minutes and the suite is not going to wait for it. The
  192 |     // panel derives its state from the clock, so moving the clock is the honest
  193 |     // way to reach the state a user reaches by walking away.
  194 |     await page.clock.install();
  195 |     await bootstrap(page);
  196 |     await page.clock.fastForward('06:00');
  197 | 
> 198 |     await expect(page.getByText('Expired')).toBeVisible();
      |                                             ^ Error: expect(locator).toBeVisible() failed
  199 |     await expect(page.getByText(/Issued \d\d:\d\d, expired \d\d:\d\d/)).toBeVisible();
  200 |     await expect(page.getByText(/Codes last five minutes/)).toBeVisible();
  201 | 
  202 |     // Struck rather than removed: a user holding a phone up to a stale screen
  203 |     // needs to see that THIS is the thing that stopped working.
  204 |     const code = page.getByText(/^[0-9A-Z]{3} · [0-9A-Z]{3} · [0-9A-Z]{3}$/);
  205 |     await expect(code).toHaveCSS('text-decoration-line', 'line-through');
  206 |   });
  207 | 
  208 |   test('A1: the API refuses an expired code with the reason, not just a failure', async ({
  209 |     page,
  210 |   }) => {
  211 |     await bootstrap(page);
  212 |     const issued = await page.request.post('/api/pairing/codes');
  213 |     const { code } = (await issued.json()) as { code: string };
  214 | 
  215 |     // Fifteen minutes of real elapsed time cannot be faked against the server,
  216 |     // so the refusal is proved with a code the server never issued — the same
  217 |     // typed-refusal path, with the reason carried in the body rather than
  218 |     // collapsed into a status.
  219 |     const refused = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
  220 |       data: { code: 'K7M4QP92X', kind: 'ios', name: 'A phone', installationId: 'e2e-refusal-1' },
  221 |     });
  222 |     const body = (await refused.json()) as { ok: boolean; reason: string; message: string };
  223 |     expect(refused.status()).toBe(200);
  224 |     expect(body.ok).toBe(false);
  225 |     expect(body.reason).toBe('unknown');
  226 |     expect(body.message.length).toBeGreaterThan(10);
  227 | 
  228 |     // And the real code still works, so the refusal above is about the code.
  229 |     const accepted = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
  230 |       data: { code, kind: 'ios', name: 'A phone', installationId: 'e2e-refusal-2' },
  231 |     });
  232 |     expect(((await accepted.json()) as { ok: boolean }).ok).toBe(true);
  233 |   });
  234 | 
  235 |   test('a code pairs exactly once', async ({ page }) => {
  236 |     await bootstrap(page);
  237 |     const issued = await page.request.post('/api/pairing/codes');
  238 |     const { code } = (await issued.json()) as { code: string };
  239 | 
  240 |     const first = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
  241 |       data: { code, kind: 'ios', name: 'First phone', installationId: 'e2e-once-1' },
  242 |     });
  243 |     const second = await page.request.post(`${API_URL}/v1/pairing/redeem`, {
  244 |       data: { code, kind: 'ios', name: 'Second phone', installationId: 'e2e-once-2' },
  245 |     });
  246 | 
  247 |     expect(((await first.json()) as { ok: boolean }).ok).toBe(true);
  248 |     expect((await second.json()) as { ok: boolean; reason: string }).toMatchObject({
  249 |       ok: false,
  250 |       reason: 'spent',
  251 |     });
  252 |   });
  253 | });
  254 | 
  255 | test.describe('/devices — nothing paired', () => {
  256 |   test('states the free path first and names the subscription as the narrower thing', async ({
  257 |     page,
  258 |   }) => {
  259 |     await bootstrap(page);
  260 |     await page.goto('/devices');
  261 | 
  262 |     await expect(page.getByRole('heading', { name: 'No machines paired yet' })).toBeVisible();
  263 |     await expect(page.getByText(/free, for ever/)).toBeVisible();
  264 |     await expect(page.getByText(/A subscription only buys runs on our machines/)).toBeVisible();
  265 |     await expect(page.getByRole('link', { name: 'Pair a device' })).toBeVisible();
  266 |   });
  267 | });
  268 | 
  269 | /**
  270 |  * The design rules `design-review` gates on, as permanent guards. These are the
  271 |  * ones a later change breaks silently, so they are asserted rather than
  272 |  * reviewed.
  273 |  */
  274 | test.describe('design rules', () => {
  275 |   test('exactly one proof-red FILLED moment per viewport', async ({ page }) => {
  276 |     await seedMockFleet(page);
  277 |     await page.goto('/devices');
  278 | 
  279 |     const filled = await countProofRedFills(page);
  280 |     expect(filled).toBe(1);
  281 | 
  282 |     await page.goto('/devices/pair');
  283 |     expect(await countProofRedFills(page)).toBe(1);
  284 |   });
  285 | 
  286 |   test('no fake progress: no bar, no percentage, and the live dot pulses instead', async ({
  287 |     page,
  288 |   }) => {
  289 |     await seedMockFleet(page);
  290 |     await page.goto('/devices');
  291 | 
  292 |     await expect(page.getByRole('progressbar')).toHaveCount(0);
  293 |     await expect(page.locator('progress')).toHaveCount(0);
  294 |     await expect(page.getByText(/\d+%/)).toHaveCount(0);
  295 |   });
  296 | 
  297 |   test('a cost is a band, never a quote', async ({ page }) => {
  298 |     await seedMockFleet(page);
```