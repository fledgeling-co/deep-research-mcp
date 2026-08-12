import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ACTIVITY_STALL_DEADLINE_SECONDS,
  activityDismissAtMillis,
  decideRunState,
  formatAlsoSentTo,
  fundingRefusalMessage,
  isReachable,
  liveActivityStateForRun,
  noticeFor,
  routeQuestion,
  startRefusalKindFor,
  type ClarifyingQuestion,
  type FailureClass,
  type MemberState,
  type Run,
  type RunNoticeKind,
  type RunState,
  type StartRunRequest,
  type StartRunResponse,
} from '@dossier/contract';
import { DEVICE_STORE, type DeviceStore } from '../pairing/ports';
import { DevicesService } from '../devices/devices.service';
import { BudgetsService } from '../budgets/budgets.service';
import {
  MAX_RUNS_RETURNED,
  QUESTION_STORE,
  RUN_ACTIVITY_NOTIFIER,
  RUN_NOTIFIER,
  RUN_STORE,
  RevisionConflictError,
  TERMINAL_RUN_STATES,
  UNSTORED_REVISION,
  type QuestionDoc,
  type QuestionStore,
  type RunActivityNotifier,
  type RunDoc,
  type RunNotifier,
  type RunStore,
} from './ports';

const logger = new Logger('RunsService');

/**
 * How many times a read-modify-write is re-read before it gives up.
 *
 * Each attempt is one read and one conditional write, and an attempt only
 * repeats when another writer landed in between — so the cost is paid only under
 * real contention. Four covers the contention this product actually has (a
 * progress timer, a question, a cancel) with room to spare, and bounds the tail
 * rather than letting a hot run retry indefinitely while holding a request open.
 */
const MAX_REVISE_ATTEMPTS = 4;

/**
 * Runs, over the wire.
 *
 * Every query is scoped by the fleet the credential resolved to, and there is no
 * method that takes a fleet id from the caller (CP §4 A01).
 *
 * ## What this service does NOT decide
 *
 * Whether a run fits a budget (`BudgetsService`), whether a target can take work
 * (`decideDispatch`, through `DevicesService`), and whether a run is done
 * (`decideRunState`). Three features already own those answers; a fourth
 * opinion here is how they come to disagree, and two of the three are about
 * money.
 */
@Injectable()
export class RunsService {
  constructor(
    @Inject(RUN_STORE) private readonly runs: RunStore,
    @Inject(QUESTION_STORE) private readonly questions: QuestionStore,
    @Inject(RUN_NOTIFIER) private readonly notifier: RunNotifier,
    @Inject(RUN_ACTIVITY_NOTIFIER) private readonly activity: RunActivityNotifier,
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
    private readonly fleet: DevicesService,
    private readonly budgets: BudgetsService,
  ) {}

  /**
   * Every run in the fleet, newest first.
   *
   * Bounded: an unbounded list query on a path every client polls is the
   * hot-path shape CP §6.14 names.
   */
  async listFor(fleetId: string, now: number): Promise<{ runs: Run[]; now: number }> {
    const docs = await this.runs.listByFleet(fleetId, MAX_RUNS_RETURNED);
    return {
      runs: docs
        .map((doc) => this.withCurrentState(doc, now))
        .sort((a, b) => b.startedAt - a.startedAt),
      now,
    };
  }

  /**
   * Re-derives the state on every read rather than trusting the stored one.
   *
   * A run whose executor died stops writing, and a stored `running` would then
   * stay `running` for ever — the exact "reports a state it is no longer in"
   * shape this feature exists to prevent. Stall detection is a function of the
   * clock, so it only produces the right answer if it is evaluated against the
   * clock at READ time.
   */
  private withCurrentState(doc: RunDoc, now: number): Run {
    const run = toRun(doc);

    // A settled run is history: its state was decided when it settled and must
    // not be recomputed, or every finished run would eventually be re-labelled
    // stalled once its last progress aged past the window.
    if (TERMINAL_RUN_STATES.has(run.state)) return run;

    const decision = decideRunState({
      members: run.members.map((m) => ({
        id: m.id,
        label: m.label,
        state: m.state,
        failure: m.failure,
      })),
      cancelledAt: null,
      awaitingAnswer: run.state === 'awaitingAnswer',
      offline: run.state === 'paused',
      lastProgressAt: run.lastProgressAt,
      now,
    });

    return { ...run, state: decision.state, reason: decision.reason };
  }

  async find(fleetId: string, runId: string, now: number): Promise<Run | null> {
    const doc = await this.runs.find(fleetId, runId);
    return doc === null ? null : this.withCurrentState(doc, now);
  }

  /**
   * Starts a run, or refuses it before anything spends.
   *
   * The order is the point, and it is cheapest-and-most-refusable first:
   *
   *  1. the target must be able to take work — `decideDispatch`, re-checked at
   *     process time rather than trusted from the fleet list the client read;
   *  2. the budget must have room — `decideSpend`, charged at the estimate's
   *     HIGH end.
   *
   * Both refuse with `charged: false`, because both happen before spend. That
   * literal is a type in `@dossier/contract`, so a refusal that claimed a charge
   * would not compile.
   */
  async start(
    fleetId: string,
    originDeviceId: string,
    body: StartRunRequest,
    now: number,
  ): Promise<StartRunResponse> {
    // The dispatch guard, re-checked at process time rather than trusted from
    // the fleet list the client read (CP §6.14).
    const dispatch = await this.fleet.preflight(fleetId, body.targetId, now);

    if (!dispatch.ok) {
      return {
        ok: false,
        refusal: {
          kind: dispatch.reason === 'cloud-unavailable' ? 'cloud-unavailable' : 'dispatch',
          message: dispatch.message,
          detail: dispatch.alternatives
            .map((a) => `${a.name} — ${a.detail}`)
            .join(' · '),
          charged: false,
        },
      };
    }

    const estimate = estimateFor(body.tier);
    const providers = providersFor(body.tier);
    const decision = await this.budgets.preflight(
      fleetId,
      {
        estimate,
        requested: providers,
        // Whose money pays follows where the job runs (DOS-credits). A run on
        // one of the user's own Macs spends the user's own keys even when this
        // service holds no record of them; only a cloud run can reach credits.
        execution: body.targetId === 'cloud' ? 'cloud' : 'local',
      },
      now,
    );

    if (!decision.ok) {
      return {
        ok: false,
        refusal: {
          // Not hardcoded to `budget` any more. A run refused for having no key
          // and no subscription is not a spend refusal, and telling somebody to
          // raise a limit nothing touched is how a correct guard reads as a
          // broken product. The mapping lives in `@dossier/contract` beside the
          // refusals themselves (`startRefusalKindFor`).
          kind: startRefusalKindFor(decision.refusals),
          message: decision.message,
          // The refusal's own sentence, from the shared rules. Reconstructing it
          // here would give the web and the Mac two different wordings for one
          // event.
          detail: decision.refusals.map(fundingRefusalMessage).join(' '),
          charged: false,
        },
      };
    }

    const run: RunDoc = {
      fleetId,
      id: `run_${cryptoId()}`,
      // A run carries a human label from the moment it exists, because the
      // ledger row is labelled with it (APPS-00). The engine replaces this with
      // the AI-generated title once it has one.
      title: firstLine(body.question),
      summary: null,
      question: body.question,
      state: body.skipInterview ? 'running' : 'awaitingAnswer',
      tier: body.tier,
      targetId: dispatch.targetId,
      targetName: dispatch.targetName,
      originDeviceId,
      startedAt: now,
      finishedAt: null,
      lastProgressAt: now,
      members: providers.map((provider) => ({
        id: `${provider}`,
        label: provider,
        state: 'pending' as MemberState,
        failure: null,
        attempt: 0,
        resumeAt: null,
        detail: 'queued',
      })),
      estimate,
      reason: null,
      reportSlug: null,
      // Not read from anywhere — this is the one place a run is minted, so the
      // write is an insert and the unique index is what refuses a second one.
      revision: UNSTORED_REVISION,
    };

    const stored = await this.runs.save(run);
    return { ok: true, run: toRun(stored) };
  }

  /**
   * A read-modify-write on one run, re-read when another writer got there first.
   *
   * This loop is where the store's conditional write turns into a product
   * behaviour. `change` is handed the CURRENT stored document every time round,
   * so a retry re-merges against what actually landed rather than replaying a
   * decision made about a document that no longer exists — replaying it is the
   * lost update, only slower.
   *
   * `change` returning `null` means there is nothing to write; the caller gets
   * the document as read and `written: false`, which is how the guards that
   * short-circuit ("a settled run is history") stay exactly where they were.
   *
   * A conflict that outlives the attempts is rethrown rather than swallowed. It
   * is a request worth repeating, and the controller says so with a 409 — the
   * one thing it must never be is a success reported over a write that did not
   * happen.
   */
  private async reviseRun(
    fleetId: string,
    runId: string,
    change: (doc: RunDoc) => RunDoc | null,
  ): Promise<{ doc: RunDoc; written: boolean } | null> {
    let lastConflict: RevisionConflictError | null = null;

    for (let attempt = 0; attempt < MAX_REVISE_ATTEMPTS; attempt += 1) {
      const doc = await this.runs.find(fleetId, runId);
      if (doc === null) return null;

      const next = change(doc);
      if (next === null) return { doc, written: false };

      try {
        return { doc: await this.runs.save(next), written: true };
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
        lastConflict = error;
      }
    }

    throw lastConflict ?? new Error(`run ${runId} could not be written`);
  }

  /** The same loop for a question — see `reviseRun`. */
  private async reviseQuestion(
    fleetId: string,
    questionId: string,
    change: (doc: QuestionDoc) => QuestionDoc | null,
  ): Promise<{ doc: QuestionDoc; written: boolean } | null> {
    let lastConflict: RevisionConflictError | null = null;

    for (let attempt = 0; attempt < MAX_REVISE_ATTEMPTS; attempt += 1) {
      const doc = await this.questions.find(fleetId, questionId);
      if (doc === null) return null;

      const next = change(doc);
      if (next === null) return { doc, written: false };

      try {
        return { doc: await this.questions.save(next), written: true };
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
        lastConflict = error;
      }
    }

    throw lastConflict ?? new Error(`question ${questionId} could not be written`);
  }

  /**
   * Forward progress on a run — and the trigger a Live Activity needs.
   *
   * A1–A3 and A5 all had triggers already (`start`, `askQuestion`, `cancel`).
   * A4 did not, and code with no caller is exactly the shape this feature
   * exists to remove: three merged items each stopped one seam short and the
   * result was a product where nothing arrived.
   *
   * **It adds no opinion about run state.** The members go in, `decideRunState`
   * decides — through the same `withCurrentState` every read already uses — and
   * what comes out is persisted only when it settles. A run still going keeps
   * deriving its state at read time, which is what makes the stall watchdog work
   * on the reader's clock rather than on the last writer's.
   */
  async progress(
    fleetId: string,
    runId: string,
    input: { members: ProgressMemberInput[] },
    now: number,
  ): Promise<Run | null> {
    const revised = await this.reviseRun(fleetId, runId, (doc) => {
      // A settled run is history. A late report from an executor that had not
      // noticed a cancellation must not resurrect a run the user stopped, and
      // `withCurrentState` already refuses to recompute one for the same reason.
      if (TERMINAL_RUN_STATES.has(doc.state)) return null;

      // `lastProgressAt` is the whole of the stall watchdog: it is the number
      // `decideRunState` measures against, so a route that recorded members and
      // forgot this would let a healthy run be declared stalled.
      //
      // The merge is INSIDE the revision loop rather than computed once outside
      // it. A retry re-folds this report into whatever landed in between, so two
      // members reporting at the same instant both survive; folding it into the
      // document read before the conflict would put the lost update back.
      const progressed: RunDoc = {
        ...doc,
        members: mergeMembers(doc.members, input.members),
        lastProgressAt: now,
      };

      const derived = this.withCurrentState(progressed, now);
      return TERMINAL_RUN_STATES.has(derived.state)
        ? { ...progressed, state: derived.state, reason: derived.reason, finishedAt: now }
        : progressed;
    });

    if (revised === null) return null;
    if (!revised.written) return toRun(revised.doc);

    const run = this.withCurrentState(revised.doc, now);
    this.announce(fleetId, run, now);
    return run;
  }

  /**
   * Raises a clarifying question and routes it back to whoever started the run.
   *
   * The origin device leads. Reachable others are also delivered to, because a
   * user who walked away from the Mac must not be the reason a run waits for
   * ever — the mock states that outcome directly.
   *
   * **A settled run cannot be reopened by a late question.** An executor that
   * asks one a moment after the person pressed Stop would otherwise take a
   * `cancelled` run back to `awaitingAnswer`, and `withCurrentState` would then
   * report it live — the "reports a state it is no longer in" shape this whole
   * area exists to prevent. `answerQuestion` already refuses to move a run that
   * is not `awaitingAnswer` and `cancel` refuses to re-settle one; this was the
   * one path with no such guard, and it mattered less while a resurrected run
   * died at the next restart. It does not die now (`DOS-run-persistence`).
   */
  async askQuestion(
    fleetId: string,
    runId: string,
    input: { questionId: string; prompt: string; ordinal: number; total: number; field?: string },
    now: number,
  ): Promise<QuestionDoc | null> {
    const run = await this.runs.find(fleetId, runId);
    if (run === null) return null;
    if (TERMINAL_RUN_STATES.has(run.state)) return null;

    const docs = await this.devices.listByFleet(fleetId);
    const deliveries = routeQuestion({
      originDeviceId: run.originDeviceId,
      devices: docs.map((d) => ({
        id: d.id,
        name: d.name,
        reachable: isReachable(d.lastSeenAt, now),
      })),
    });

    const question: QuestionDoc = {
      fleetId,
      id: input.questionId,
      runId,
      ordinal: input.ordinal,
      total: input.total,
      prompt: input.prompt,
      helpText: null,
      field: input.field ?? null,
      askedAt: now,
      answeredAt: null,
      answeredByDeviceId: null,
      answer: null,
      deliveredTo: deliveries,
      revision: UNSTORED_REVISION,
    };

    const stored = await this.recordQuestion(fleetId, question);
    // Re-read and re-checked rather than written from the `run` above: between
    // that read and here the executor may have reported progress, and a blind
    // write of `{ ...run, awaitingAnswer }` would erase it — which is precisely
    // the pair of writers this feature is about.
    await this.reviseRun(fleetId, runId, (doc) =>
      TERMINAL_RUN_STATES.has(doc.state)
        ? null
        : { ...doc, state: 'awaitingAnswer', lastProgressAt: now },
    );

    const notice = noticeFor({
      kind: 'question',
      runTitle: run.title,
      questionPrompt: input.prompt,
    });
    // Notifying must never fail the run: losing a report because a push did not
    // go out would invert what matters. Voided with a catch that logs (CP §6.8's
    // audit rule, same shape).
    void this.notifier
      .notify({
        fleetId,
        deviceIds: deliveries.map((d) => d.deviceId),
        title: notice.title,
        body: notice.body,
        runId,
        kind: 'question',
      })
      .catch((error: unknown) => logger.warn(`question notice failed: ${String(error)}`));

    // The Activity stops claiming the run is live. `awaitingAnswer` is
    // deliberately not a live state — the run will not progress until a person
    // answers — and an Activity still spinning for a run that is waiting on you
    // is the opposite of the prompt.
    this.pushActivity(fleetId, { ...toRun(run), state: 'awaitingAnswer', lastProgressAt: now }, now);

    return stored;
  }

  /** `Also sent to · iPhone (Luke) · answered there, it continues here` */
  alsoSentTo(question: QuestionDoc): string | null {
    return formatAlsoSentTo(question.deliveredTo);
  }

  /**
   * The question row, written once.
   *
   * `questionId` comes from the executor, so an ask that timed out and was
   * retried arrives carrying an id the store already holds. Neither of the two
   * obvious answers is right: overwriting resets `askedAt` and erases an answer
   * that landed in between, and refusing turns an ordinary retry into an error.
   * So the stored question wins and is returned, which makes the route
   * idempotent on the id the caller chose.
   */
  private async recordQuestion(fleetId: string, question: QuestionDoc): Promise<QuestionDoc> {
    try {
      return await this.questions.save(question);
    } catch (error) {
      if (!(error instanceof RevisionConflictError)) throw error;
      const existing = await this.questions.find(fleetId, question.id);
      // Gone between the conflict and the read — nothing to prefer, so the
      // conflict stands rather than being reported as a successful ask.
      if (existing === null) throw error;
      return existing;
    }
  }

  /**
   * Answers a question from ANY paired device, attributed to the answerer.
   *
   * Answering is deliberately not restricted to the origin: the whole point of
   * routing it to the phone as well is that it can be answered there. The origin
   * is who it was ADDRESSED to, not who is permitted to reply — the fleet
   * credential is the authorisation, and it is already established by the guard.
   */
  async answerQuestion(
    fleetId: string,
    answeredByDeviceId: string,
    input: { questionId: string; answer: string },
    now: number,
  ): Promise<ClarifyingQuestion | null> {
    const revised = await this.reviseQuestion(fleetId, input.questionId, (question) =>
      // Already answered: leave it alone rather than overwriting. Two devices
      // answering within a second must not have the second reply silently
      // replace the first — and this check is only load-bearing because the
      // store refuses a stale write. Before that, a second answerer could pass
      // it and still overwrite, because the check and the write were two
      // operations with a network round trip between them.
      question.answeredAt !== null
        ? null
        : { ...question, answer: input.answer, answeredAt: now, answeredByDeviceId },
    );
    if (revised === null) return null;

    if (revised.written) {
      await this.reviseRun(fleetId, revised.doc.runId, (run) =>
        run.state === 'awaitingAnswer' ? { ...run, state: 'running', lastProgressAt: now } : null,
      );
    }

    return toQuestion(revised.doc);
  }

  /** The open question on a run, if it has one. */
  async openQuestion(fleetId: string, runId: string): Promise<QuestionDoc | null> {
    return this.questions.open(fleetId, runId);
  }

  /**
   * Stops a run.
   *
   * A request, not a kill: the executor observes it and winds down. Settling it
   * here is honest because `decideRunState` treats a cancellation as outranking
   * a member still finishing — the person asked, and the answer is not "still
   * running".
   */
  async cancel(fleetId: string, runId: string, now: number): Promise<Run | null> {
    const revised = await this.reviseRun(fleetId, runId, (run) =>
      TERMINAL_RUN_STATES.has(run.state)
        ? null
        : { ...run, state: 'cancelled' as RunState, finishedAt: now, reason: 'Stopped.' },
    );
    if (revised === null) return null;

    const cancelled = toRun(revised.doc);
    if (!revised.written) return cancelled;

    // A5: the Activity ends remotely when the run settles, however it settled.
    // A cancel dismisses at once rather than lingering, and raises no banner —
    // the person pressed stop and does not need to be told what they just did.
    this.announce(fleetId, cancelled, now);
    return cancelled;
  }

  // ── telling the fleet ──────────────────────────────────────────────────────

  /**
   * The Activity, and — once a run settles — the banner.
   *
   * Both are fire-and-forget with a logging catch, which is acceptance A8:
   * nothing on this path can fail a run. Losing a report because a push did not
   * go out would invert what matters.
   */
  private announce(fleetId: string, run: Run, now: number): void {
    this.pushActivity(fleetId, run, now);

    if (!TERMINAL_RUN_STATES.has(run.state)) return;
    const kind = noticeKindFor(run.state);
    // A cancel has no notice. Every other ending does.
    if (kind === null) return;

    const notice = noticeFor({
      kind,
      runTitle: run.title,
      summary: run.summary,
      reason: run.reason,
    });

    void this.notifyFleet(fleetId, run.id, kind, notice.title, notice.body).catch(
      (error: unknown) => logger.warn(`run ${kind} notice failed: ${String(error)}`),
    );
  }

  /**
   * Every paired device hears that a run landed.
   *
   * Fleet-wide rather than routed to the origin, matching the budget notifier's
   * reasoning: a run belongs to the fleet — it is the fleet's ledger row and the
   * fleet's report — rather than to the machine that happened to dispatch it. A
   * clarifying question is the case that IS routed, because only a person can
   * answer one and routing decides which person is asked.
   */
  private async notifyFleet(
    fleetId: string,
    runId: string,
    kind: RunNoticeKind,
    title: string,
    body: string,
  ): Promise<void> {
    const devices = await this.devices.listByFleet(fleetId);
    if (devices.length === 0) return;
    await this.notifier.notify({
      fleetId,
      deviceIds: devices.map((device) => device.id),
      title,
      body,
      runId,
      kind,
    });
  }

  /** The Live Activity for a run, updated or ended, from the state just decided. */
  private pushActivity(fleetId: string, run: Run, now: number): void {
    const settled = TERMINAL_RUN_STATES.has(run.state);
    void this.activity
      .update({
        fleetId,
        runId: run.id,
        state: liveActivityStateForRun(run, now),
        event: settled ? 'end' : 'update',
        // The phone's own watchdog: if this server stops sending, iOS dims the
        // Activity rather than presenting a frozen frame as current. Not set on
        // an end, which is already the last frame.
        staleAtMillis: settled ? null : now + ACTIVITY_STALL_DEADLINE_SECONDS * 1000,
        dismissAtMillis: settled ? activityDismissAtMillis(run.state, now) : null,
      })
      .catch((error: unknown) => logger.warn(`live activity update failed: ${String(error)}`));
  }
}

/** One member's reported state, as `POST /v1/runs/:id/progress` carries it. */
export type ProgressMemberInput = {
  id: string;
  state: MemberState;
  label?: string;
  failure?: FailureClass;
  /** A member that recovered, clearing a failure it previously reported. */
  clearFailure?: boolean;
  detail?: string;
  attempt?: number;
};

/** The schema's own ceiling on a panel, so a merge cannot produce an invalid run. */
const MAX_RUN_MEMBERS = 16;

/**
 * The reported members, folded into the ones the run already has.
 *
 * Matched on id and **patched**, not replaced wholesale: an executor reporting
 * that one member finished should not have to restate the other four, and a
 * report that omitted them would otherwise erase their detail lines.
 *
 * An unknown id is APPENDED rather than rejected. Which members a run has is the
 * engine's decision — a panel is assembled from whatever CLIs are signed in —
 * and a transport that refused a member it had not seen at dispatch would be
 * holding an opinion about panel composition that belongs to the runner.
 */
function mergeMembers(
  existing: Run['members'],
  reported: ProgressMemberInput[],
): Run['members'] {
  const merged = existing.map((member) => ({ ...member }));

  for (const update of reported) {
    const found = merged.find((member) => member.id === update.id);
    if (found === undefined) {
      if (merged.length >= MAX_RUN_MEMBERS) continue;
      merged.push({
        id: update.id,
        label: update.label ?? update.id,
        state: update.state,
        failure: update.failure ?? null,
        attempt: update.attempt ?? 0,
        resumeAt: null,
        detail: update.detail ?? '',
      });
      continue;
    }
    found.state = update.state;
    if (update.label !== undefined) found.label = update.label;
    if (update.detail !== undefined) found.detail = update.detail;
    if (update.attempt !== undefined) found.attempt = update.attempt;
    if (update.failure !== undefined) found.failure = update.failure;
    else if (update.clearFailure === true) found.failure = null;
  }

  return merged;
}

/**
 * Which banner a settled run raises, if any.
 *
 * `cancelled` raises none, for the same reason its Activity dismisses at once:
 * the person pressed stop, and telling them they stopped it is the notification
 * nobody has ever wanted.
 */
function noticeKindFor(state: RunState): RunNoticeKind | null {
  switch (state) {
    case 'done':
      return 'landed';
    case 'failed':
      return 'failed';
    case 'stalled':
      return 'stalled';
    default:
      return null;
  }
}

/**
 * Strips the authorisation scope before a document leaves the service.
 *
 * Written as an explicit mapper rather than a rest-destructure so that adding a
 * server-only field to `RunDoc` is a compile error here rather than a field that
 * silently ships to every client.
 */
function toRun(doc: RunDoc): Run {
  return {
    id: doc.id,
    title: doc.title,
    summary: doc.summary,
    question: doc.question,
    state: doc.state,
    tier: doc.tier,
    targetId: doc.targetId,
    targetName: doc.targetName,
    originDeviceId: doc.originDeviceId,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt,
    lastProgressAt: doc.lastProgressAt,
    members: doc.members,
    estimate: doc.estimate,
    reason: doc.reason,
    reportSlug: doc.reportSlug,
  };
}

/** Same, for a question: `deliveredTo` is delivery bookkeeping, not client data. */
function toQuestion(doc: QuestionDoc): ClarifyingQuestion {
  return {
    id: doc.id,
    runId: doc.runId,
    ordinal: doc.ordinal,
    total: doc.total,
    prompt: doc.prompt,
    helpText: doc.helpText,
    field: doc.field,
    askedAt: doc.askedAt,
    answeredAt: doc.answeredAt,
    answeredByDeviceId: doc.answeredByDeviceId,
    answer: doc.answer,
  };
}

/**
 * The estimate band for a tier.
 *
 * A BAND, and it stays one. The engine's own documented figures: fast is
 * ~$1–3 and max ~$3–7, which is exactly what every mock prints.
 */
export function estimateFor(tier: 'fast' | 'max'): { lowUsd: number; highUsd: number } {
  return tier === 'fast' ? { lowUsd: 1, highUsd: 3 } : { lowUsd: 3, highUsd: 7 };
}

/** Which providers a tier spends on. */
export function providersFor(tier: 'fast' | 'max'): ('gemini' | 'perplexity')[] {
  return tier === 'fast' ? ['gemini'] : ['gemini', 'perplexity'];
}

/** A provisional title until the engine generates one. Never blank. */
function firstLine(question: string): string {
  const line = question.trim().split('\n')[0] ?? '';
  const trimmed = line.length > 120 ? `${line.slice(0, 117)}…` : line;
  return trimmed.length > 0 ? trimmed : 'Untitled run';
}

function cryptoId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}
