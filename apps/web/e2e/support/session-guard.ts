import { readFileSync } from 'node:fs';
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';

/**
 * Fails the run when the browser-session lane did not actually execute.
 *
 * This fleet already holds Mongo to the rule *report a SKIP as a skip, never as
 * a pass*. This extends it to the e2e lane, where the same failure is harder to
 * see: `DOS-fleet-link-surface` updated three assertions inside session-
 * dependent cases, **none of them ran**, and the only thing standing between
 * that and a report claiming three green assertions was one runner choosing to
 * write the limit down. An unexercised assertion is indistinguishable from a
 * passing one unless something checks.
 *
 * The lane is identified from the source rather than from an annotation: a spec
 * that calls `signIn(` needs a session. That keeps the guard true when a new
 * suite is added without anyone remembering this file exists — and it fails
 * closed, because a spec it cannot read is treated as session-dependent.
 */
export default class SessionGuard implements Reporter {
  private sessionTests = 0;
  private sessionPassed = 0;
  private readonly cache = new Map<string, boolean>();

  private needsSession(file: string): boolean {
    const cached = this.cache.get(file);
    if (cached !== undefined) return cached;
    let answer: boolean;
    try {
      answer = readFileSync(file, 'utf8').includes('signIn(');
    } catch {
      // Fail closed. A file we cannot read is assumed to carry the lane, so a
      // guard that has gone blind reports a problem rather than an all-clear.
      answer = true;
    }
    this.cache.set(file, answer);
    return answer;
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    for (const test of suite.allTests()) {
      if (this.needsSession(test.location.file)) this.sessionTests += 1;
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === 'passed' && this.needsSession(test.location.file)) {
      this.sessionPassed += 1;
    }
  }

  async onEnd(result: FullResult): Promise<{ status: FullResult['status'] } | void> {
    if (this.sessionTests === 0) return; // No session cases selected — nothing to guarantee.
    if (this.sessionPassed > 0) {
      console.log(
        `\n  session lane: ${this.sessionPassed}/${this.sessionTests} cases in session-dependent ` +
          `specs passed.`,
      );
      return;
    }
    console.error(
      `\n  THE BROWSER-SESSION LANE DID NOT RUN.\n` +
        `  ${this.sessionTests} cases live in specs that need a signed-in browser and NOT ONE\n` +
        `  passed, so every assertion inside them is unexercised. Do not read this run as\n` +
        `  covering them, whatever the other counts say.\n` +
        `  Usual cause: the harness cannot reach Mongo or Redis — see the preflight\n` +
        `  in apps/web/e2e-global-setup.ts and apps/web/e2e/support/env.ts.\n`,
    );
    return { status: result.status === 'passed' ? 'failed' : result.status };
  }
}
