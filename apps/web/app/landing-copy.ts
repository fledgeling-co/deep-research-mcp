import { FREE_TIER_NOTE, ONE_ENTITLEMENT_NOTE, formatPlanPrice } from '@dossier/contract';

/**
 * The landing page's copy, as data.
 *
 * Separated from the page body for two reasons, and neither is tidiness.
 *
 * **Every claim here is carried, not written.** `spec-DOS-web-landing.md` §3 is
 * a table with one row per line below, naming the source it came from —
 * `OVERVIEW.md`, `docs/MARKETING-FEATURES.md`, `design/DESIGN.md`, or the web
 * mock. This is the only route in the product whose reader has never seen the
 * product, so it is the only route where a plausible-sounding sentence reaches
 * somebody with no way to check it. Keeping the claims as a reviewable list
 * rather than as strings buried in JSX is what makes that table checkable.
 *
 * **The accent budget is a value, not a style.** DESIGN.md §2 allows one
 * proof-red FILL per viewport, and `filledAccents` counts them so the rule is
 * asserted against a projection rather than against markup. Markup can carry
 * the right words for the wrong reason and keeps passing after somebody deletes
 * the element that carried them — the reason `credits-panel.ts` does the same.
 */

/** How a call to action is painted. Exactly one `accent` exists on the page. */
export type CtaEmphasis = 'accent' | 'ink' | 'ghost';

export type Cta = {
  readonly label: string;
  readonly href: string;
  readonly emphasis: CtaEmphasis;
};

export type Step = { readonly ordinal: string; readonly title: string; readonly body: string };
export type Feature = { readonly title: string; readonly body: string };
export type CostBand = { readonly tier: string; readonly band: string };

export type PathCard = {
  readonly name: string;
  readonly chip: string;
  /** The headline figure. `Free` is a price, and is rendered as one. */
  readonly price: string;
  readonly unit: string;
  readonly body: string;
  readonly cta: Cta;
};

/**
 * `OVERVIEW.md` § Who it's for: *"Dossier is for the part after you walk away:
 * the run keeps going on the Mac, the phone tells you when it needs an answer,
 * and the report is waiting at a URL."*
 */
export const HEADLINE = 'Deep research that keeps running after you walk away.';

/** `OVERVIEW.md` § Positioning in one line, clause for clause. */
export const STANDFIRST =
  'A control plane for deep research across macOS, iPhone, iPad and the web. Your provider ' +
  'keys and a separate budget per key in one place, your own Macs doing the work, and a ' +
  'report at a shareable URL when it lands.';

/**
 * `MARKETING-FEATURES.md` § Pricing rows 1–2, and `OVERVIEW.md`'s positioning
 * line for the second sentence. The free path is stated in the hero rather than
 * only on the pricing band, because a reader who leaves after one screen should
 * still have been told the product is free on hardware they own.
 */
export const FREE_LINE =
  'Running on your own Mac is free, for ever — as is pointing the apps at your own ' +
  'deployment. A subscription buys cloud execution and nothing else.';

/**
 * The runner tiers as the web mock's composer draws them, against the engine's
 * own published bands. A band, never a quote — DESIGN.md §7.
 */
export const COST_BANDS: readonly CostBand[] = [
  { tier: 'fast — 4–20 min', band: '≈ $1–3' },
  { tier: 'max — 10–60 min', band: '≈ $3–7' },
];

export const COST_NOTE =
  'An estimate band, never a quote. A run that would exceed the budget on that key is ' +
  'refused before any money moves, and tells you what it would have cost.';

/** `OVERVIEW.md` § How Dossier answers it, one step per paragraph. */
export const STEPS: readonly Step[] = [
  {
    ordinal: '01',
    title: 'Your Mac holds the keys',
    body:
      'Provider keys, a separate budget per key, and the choice of runner live on a machine ' +
      'you own. Four keys means four independent caps rather than one you have to reason about.',
  },
  {
    ordinal: '02',
    title: 'Walk away',
    body:
      'The run keeps going on the Mac. Its clarifying questions arrive on your phone as a ' +
      'notification, and a temporary failure retries rather than ending the run.',
  },
  {
    ordinal: '03',
    title: 'The report is at a URL',
    body:
      'Send someone the research instead of a file. The source and distilled markdown ' +
      'download from the same page.',
  },
];

/**
 * One card per `MARKETING-FEATURES.md` row, compressed and never extended. The
 * rows chosen are the ones whose benefit is legible without the product in
 * front of you; the rest of the table is not summarised here, because a
 * marketing page that lists everything states nothing.
 */
export const FEATURES: readonly Feature[] = [
  {
    title: 'A budget per key',
    body:
      'Each key carries its own limit, period and spend. A run is charged at the high end of ' +
      'its band, so a cap cannot be walked past by rounding.',
  },
  {
    title: 'Refused before spend, not after',
    body:
      'A run that would breach its budget is blocked at dispatch, and the reason reaches an ' +
      'agent driving the product as well as the screen.',
  },
  {
    title: 'A ledger you can read a month later',
    body:
      "Every transaction carries the run's generated title and one-line summary, so a spend " +
      'list reads as what you bought.',
  },
  {
    title: 'A fleet you can read',
    body:
      'Which machine is reachable and keyed, before you send it work. An unreachable Mac is ' +
      'dimmed, never hidden.',
  },
  {
    title: 'Pair a phone to your Macs',
    body:
      'A QR code, or a short code read aloud across a room, with an explicit countdown. ' +
      'Pairing over the LAN needs no account.',
  },
  {
    title: 'Drive it from an agent',
    body:
      'A second MCP server exposes the app itself — create a run, get back the report URL ' +
      'and each markdown file, plus any budget issue.',
  },
];

/** The live run the terminal band depicts, from the web mock's dashboard. */
export const RUN_STATUS = 'running · 14:19 elapsed · ≈ $3–7';

export const RUN_NOTE =
  'Elapsed time and a cost band, not a percentage. A 4–60 minute job cannot honestly ' +
  'compute one, so the product does not draw one.';

/**
 * The hero's two actions.
 *
 * **The page's single proof-red fill is the free one**, and that is the whole
 * argument: pairing your own Mac is free for ever, and a landing page whose only
 * saturated moment sold the subscription would misstate the product to the
 * reader least equipped to notice.
 *
 * Neither call to action offers a download. Neither the Mac app nor an App
 * Store listing has a distribution channel yet (`OVERVIEW.md` § Status), so the
 * one false claim available to this page is a "Download for Mac" button, and it
 * is absent rather than disabled. Every href below reaches a route that exists.
 */
export function heroCtas(): readonly Cta[] {
  return [
    { label: 'Pair a Mac — free', href: '/devices/pair', emphasis: 'accent' },
    {
      label: `Cloud runs — ${formatPlanPrice('monthly', 'web')}/mo`,
      href: '/pricing',
      emphasis: 'ghost',
    },
  ];
}

/**
 * The two paths, side by side and deliberately carrying **no accent at all**.
 *
 * The page already spent its one red fill on this same free path in the hero;
 * spending it again here would breach DESIGN.md §2, and spending it on the
 * subscription instead would contradict the hero. So free is featured in ink —
 * an ink border and an ink fill — against cloud's hairline card and ghost
 * button. Free stays the more prominent of the two without a second accent.
 */
export function paths(): readonly PathCard[] {
  return [
    {
      name: 'Your own Macs',
      chip: 'Free',
      price: 'Free',
      unit: 'for ever',
      body:
        'Your keys, your hardware. Pair as many Macs and phones as you like. Or point the ' +
        'apps at a Dossier you host yourself — also free.',
      cta: { label: 'Pair a Mac', href: '/devices/pair', emphasis: 'ink' },
    },
    {
      name: 'Cloud runs',
      chip: 'Subscription',
      price: formatPlanPrice('monthly', 'web'),
      unit: `per month · ${formatPlanPrice('monthly', 'app-store')} on the App Store`,
      body:
        'We run the job when you would rather not own or wake a Mac. Quarterly and annual ' +
        `cost less per month; ${ONE_ENTITLEMENT_NOTE.charAt(0).toLowerCase()}${ONE_ENTITLEMENT_NOTE.slice(1)}`,
      cta: { label: 'See pricing', href: '/pricing', emphasis: 'ghost' },
    },
  ];
}

/** `FREE_TIER_NOTE` verbatim — the pricing card's footnote, stated once. */
export const PRICING_FOOTNOTE = FREE_TIER_NOTE;

/** `README.md`'s leading line — the engine's claim, which the apps' sits under. */
export const FOOTER_LINE = 'Research your AI can be held to.';

/**
 * How many filled proof-red moments a set of actions declares.
 *
 * DESIGN.md §2 permits one per viewport. Counted over the whole page here
 * rather than per band, which is stricter than the rule and is the honest
 * reading for a page that scrolls: a reader passing through five bands should
 * meet the accent once, on the path that costs nothing.
 */
export function filledAccents(ctas: readonly Cta[]): number {
  return ctas.filter((cta) => cta.emphasis === 'accent').length;
}

/** Every action the page renders, in source order. */
export function allCtas(): readonly Cta[] {
  return [...heroCtas(), ...paths().map((path) => path.cta)];
}
