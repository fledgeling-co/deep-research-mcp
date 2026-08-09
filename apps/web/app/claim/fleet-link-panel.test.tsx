import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FLEET_LINK_SUPPORT_NOTE, FLEET_LINK_TAKEN_NOTE } from '@dossier/contract';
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
const render = (initial: 'unlinked' | 'linked' | 'owned-elsewhere'): string =>
  renderToStaticMarkup(<FleetLinkPanel initial={initial} />);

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
});
