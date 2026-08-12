import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  FLEET_LINK_SUPPORT_NOTE,
  FLEET_LINK_TAKEN_NOTE,
  type FleetLinkStanding,
} from '@dossier/contract';
import { FleetLinkPanel } from './fleet-link-panel';
import styles from '../devices/devices.module.css';

/**
 * The three states of the attach panel, asserted against markup.
 *
 * This repo's own rule (`apps/web/vitest.config.ts`): most of the design
 * contract is an assertion ABOUT MARKUP — which control is filled, whether a
 * refusal renders as a bar or as a statement — and those are cheaper and far
 * more precise here than in a browser. What needs a real request lives in
 * `e2e/`.
 */
// A distinctive fixed constant, never Math.random(): the disclosure cases grep
// the rendered markup for it, and a value that changes per run cannot be
// searched for. 9 August 2026.
const LINKED_AT = 1_786_233_600_000;

const standing = (state: 'unlinked' | 'linked' | 'owned-elsewhere'): FleetLinkStanding =>
  state === 'linked' ? { state, linkedAt: LINKED_AT } : { state };

const render = (state: 'unlinked' | 'linked' | 'owned-elsewhere'): string =>
  renderToStaticMarkup(<FleetLinkPanel initial={standing(state)} />);

describe('the attach-machines panel', () => {
  it('offers the action when nobody holds the fleet', () => {
    const html = render('unlinked');
    expect(html).toContain('Attach these machines');
    expect(html).toContain('paired to a device id rather than to an account');
  });

  /**
   * `DOS-fleet-unlink` changed this case deliberately.
   *
   * It previously asserted the attached state offered NO control at all, which
   * was true and was the problem: `owned-elsewhere` was stated with no action
   * behind it and a wrong attach had no route out. The attached state now offers
   * exactly one control, and it is the way back.
   */
  it('states the outcome, and offers the way back out, once attached', () => {
    const html = render('linked');
    expect(html).toContain('Machines attached');
    expect(html).toContain('Detach these machines');
    // Exactly one control: the confirm's two are behind it, not beside it.
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  /**
   * A destructive act reached in one press is not deliberate. The confirm is
   * state, so its reachability and its copy are asserted in `e2e/` where a click
   * is real; what is checkable here is that the first press cannot be the last.
   */
  it('does not put the detach itself on the resting control', () => {
    const html = render('linked');
    expect(html).not.toContain('Detach them');
    expect(html).not.toContain('Keep them attached');
  });

  /**
   * A refusal that cannot be retried must not render a control that invites a
   * retry. Pressing again can only ever fail the same way.
   */
  it('states the refusal and offers no control at all', () => {
    const html = render('owned-elsewhere');
    expect(html).toContain(FLEET_LINK_TAKEN_NOTE);
    expect(html).not.toContain('<button');
  });

  /**
   * DESIGN.md, checked in review: ONE proof-red filled moment per viewport.
   * `/claim` spends it on `Claim all N`, so nothing this panel renders may carry
   * the red fill — in any of its states.
   */
  it('never spends a proof-red fill in any state', () => {
    for (const state of ['unlinked', 'linked', 'owned-elsewhere'] as const) {
      expect(render(state)).not.toContain(styles.btnRed);
    }
  });

  /**
   * A breached budget is never a filled red bar, and neither is this — a fleet
   * held by somebody else is a statement about ownership, not an alarm.
   */
  it('renders the refusal as a notice rather than a bar', () => {
    const html = render('owned-elsewhere');
    expect(html).toContain(styles.notice);
    expect(html).toContain('role="status"');
  });

  /**
   * `--info` marks provenance and never status (DESIGN.md §2). The attached
   * state is a status, so it takes `chip-ok`, exactly as the nav's
   * `Subscribed · monthly` does.
   */
  it('marks the attached state with chip-ok, not the info chip', () => {
    const html = render('linked');
    expect(html).toContain(styles.chipOk);
    expect(html).not.toContain('chip-info');
  });

  it('says what attaching is FOR, rather than only what it does', () => {
    // The whole product reason this item exists: budget notices could not reach
    // an account that had never claimed a report.
    expect(render('unlinked')).toContain('budget warnings reach you by email');
  });

  /**
   * The refusal still offers no control — retrying cannot succeed — but it no
   * longer ends there. `DOS-fleet-unlink` exists because this state was stated
   * and unresolvable; the route out is now named on it.
   */
  it('names a route out of the refusal without offering a control', () => {
    const html = render('owned-elsewhere');
    expect(html).toContain(FLEET_LINK_SUPPORT_NOTE);
    expect(html).not.toContain('<button');
  });

  /**
   * The support line is the contract's constant rather than this panel's own
   * words. `DOS-admin` will describe the same route from the console, and two
   * descriptions of one policy is how a support answer contradicts a screen.
   */
  it('takes the support route from the contract, not from local copy', () => {
    expect(FLEET_LINK_SUPPORT_NOTE.length).toBeGreaterThan(20);
    expect(render('owned-elsewhere')).toContain(FLEET_LINK_SUPPORT_NOTE);
  });

  /** The holder's own tenancy, dated — the half of this item the brief asked for. */
  it('tells the holder when their machines were attached', () => {
    expect(render('linked')).toContain('Attached 9 August 2026');
  });

  /**
   * The disclosure boundary, at the last surface before a person reads it.
   *
   * The refusal must not date a stranger's tenancy, and this is asserted on the
   * rendered MARKUP rather than on the props — a leak that reached an attribute
   * or a title would pass every check made further up. `owned-elsewhere` has no
   * date to render, so this is the type's guarantee observed at the end of the
   * chain rather than a second rule.
   */
  it('never dates the fleet on the refusal', () => {
    const html = render('owned-elsewhere');
    expect(html).not.toContain('Attached');
    expect(html).not.toContain('2026');
    expect(html).not.toContain(String(LINKED_AT));
  });

  /**
   * An OPEN interval, never a range with a blank end.
   *
   * A live tenancy rendered as `X → ` is exactly the ambiguity
   * `FleetTenancy.releasedAt` is non-nullable to prevent — it invites a reader
   * to supply an ending. The admin console renders ENDED tenancies with that
   * arrow, so the two forms stay visibly different.
   */
  it('renders the live tenancy as an open interval', () => {
    const html = render('linked');
    expect(html).not.toContain('→');
    expect(html).not.toContain('&rarr;');
  });

  /** Reading a date is not a route to a self-service detach appearing. */
  it('does not turn the dated state into an extra control', () => {
    const html = render('linked');
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  /**
   * A CSS-module class that does not exist is `undefined`, and joining it into
   * a template literal puts the literal word into the class attribute — the
   * hazard the admin console's page states in a comment, and one this panel hit
   * during its own build by reaching for a `num` class `devices.module.css` does
   * not have. It renders, it looks right in a screenshot, and the styling is
   * silently absent.
   */
  it('emits no undefined class in any state', () => {
    for (const state of ['unlinked', 'linked', 'owned-elsewhere'] as const) {
      expect(render(state)).not.toContain('undefined');
    }
  });
});
