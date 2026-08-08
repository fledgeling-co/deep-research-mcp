# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: devices.spec.ts >> /devices — rename >> A2: a renamed Mac shows its new name on every paired client, with no re-pair
- Location: e2e/devices.spec.ts:127:7

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByText('Studio Mac — upstairs')
Expected: visible
Error: strict mode violation: getByText('Studio Mac — upstairs') resolved to 3 elements:
    1) <span class="devices-module__pLj9Ya__rowName">Studio Mac — upstairs</span> aka locator('span').filter({ hasText: /^Studio Mac — upstairs$/ })
    2) <span class="devices-module__pLj9Ya__visuallyHidden"> Studio Mac — upstairs</span> aka getByRole('button', { name: 'Rename Studio Mac — upstairs' })
    3) <span class="devices-module__pLj9Ya__visuallyHidden"> Studio Mac — upstairs</span> aka getByRole('button', { name: 'Unpair Studio Mac — upstairs' })

Call log:
  - Expect "toBeVisible" with timeout 5000ms
  - waiting for getByText('Studio Mac — upstairs')

```

# Page snapshot

```yaml
- generic [active] [ref=f1e1]:
  - generic [ref=f1e2]:
    - navigation "Main" [ref=f1e3]:
      - generic [ref=f1e4]: dossier.
      - link "Research" [ref=f1e5] [cursor=pointer]:
        - /url: /
      - link "Reports" [ref=f1e6] [cursor=pointer]:
        - /url: /
      - link "Spend" [ref=f1e7] [cursor=pointer]:
        - /url: /
      - link "Devices" [ref=f1e8] [cursor=pointer]:
        - /url: /devices
      - link "Settings" [ref=f1e9] [cursor=pointer]:
        - /url: /
      - generic [ref=f1e10]: No subscription
    - generic [ref=f1e11]:
      - generic [ref=f1e12]:
        - generic [ref=f1e13]:
          - heading "Your machines" [level=1] [ref=f1e14]
          - generic [ref=f1e15]: 4 paired · 2 can take work
        - list [ref=f1e16]:
          - listitem [ref=f1e17]:
            - generic [ref=f1e19]: Studio Mac — upstairs4 keys · 4 CLIs signed in · 2 running · answered 0s ago
            - generic [ref=f1e20]:
              - button "Rename Studio Mac — upstairs" [ref=f1e21] [cursor=pointer]:
                - text: Rename
                - generic [ref=f1e22]: Studio Mac — upstairs
              - button "Unpair Studio Mac — upstairs" [ref=f1e23] [cursor=pointer]:
                - text: Unpair
                - generic [ref=f1e24]: Studio Mac — upstairs
          - listitem [ref=f1e25]:
            - generic [ref=f1e27]: Loft MacBook Pro4 keys · 3 CLIs signed in · idle · answered 0s ago
            - generic [ref=f1e28]:
              - button "Rename Loft MacBook Pro" [ref=f1e29] [cursor=pointer]:
                - text: Rename
                - generic [ref=f1e30]: Loft MacBook Pro
              - button "Unpair Loft MacBook Pro" [ref=f1e31] [cursor=pointer]:
                - text: Unpair
                - generic [ref=f1e32]: Loft MacBook Pro
          - listitem [ref=f1e33]:
            - generic [ref=f1e35]: Mac mini (office)unreachable · never seen
            - generic [ref=f1e36]:
              - button "Rename Mac mini (office)" [ref=f1e37] [cursor=pointer]:
                - text: Rename
                - generic [ref=f1e38]: Mac mini (office)
              - button "Unpair Mac mini (office)" [ref=f1e39] [cursor=pointer]:
                - text: Unpair
                - generic [ref=f1e40]: Mac mini (office)
          - listitem [ref=f1e41]:
            - generic [ref=f1e43]: iPhone (Luke)paired 8 Aug · dispatches only · no keys held
            - button "Unpair iPhone (Luke)" [ref=f1e45] [cursor=pointer]:
              - text: Unpair
              - generic [ref=f1e46]: iPhone (Luke)
        - paragraph [ref=f1e47]: A machine that stops answering is dimmed and kept. It reappears on its own when it wakes — there is nothing to re-pair.
      - complementary [ref=f1e48]:
        - heading "Pair a device" [level=2] [ref=f1e49]
        - img "Pairing QR code. Scan it with the Dossier app on your phone." [ref=f1e50]
        - paragraph [ref=f1e599]: PRN · XTQ · V7E
        - paragraph [ref=f1e600]:
          - text: Expires in
          - time [ref=f1e601]: 4:59
        - button "New code" [ref=f1e602] [cursor=pointer]
        - paragraph [ref=f1e603]: Scan from the phone, or type it into the Mac app. Pairing your own machines is free and needs no account.
  - button "Open Next.js Dev Tools" [ref=f1e609] [cursor=pointer]
  - alert [ref=f1e613]
```

# Test source

```ts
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
> 142 |     await expect(page.getByText('Studio Mac — upstairs')).toBeVisible();
      |                                                           ^ Error: expect(locator).toBeVisible() failed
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
  198 |     await expect(page.getByText('Expired')).toBeVisible();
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
```