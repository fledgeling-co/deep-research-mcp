import { Body, Controller, Get, NotFoundException, Param, Post, UnauthorizedException, UseFilters, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Run, RunListResponse, StartRunResponse } from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { AnswerQuestionDto, AskQuestionDto, ProgressDto, StartRunDto } from './dto/runs.dto';
import { RevisionConflictFilter } from './revision-conflict.filter';
import { RunsService } from './runs.service';

/**
 * Runs, over the wire.
 *
 * Every route is device-authenticated and every query is scoped by the fleet the
 * credential resolved to. There is no route that takes a fleet id from the
 * caller (CP §4 A01) — `originDeviceId` likewise comes from the credential, not
 * the body, because it decides where a clarifying question is routed and a
 * client-supplied one would let any device redirect another's questions.
 *
 * Rate limits are per route (CP §6.11): reading runs rides the same poll as the
 * fleet and needs a high ceiling, while starting one spends money and is a human
 * pressing a button.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
// Declared on the CLASS so a write route added here later is mapped by default
// rather than 500ing on a conflict nobody remembered to handle — the same
// reasoning as the guard above.
@UseFilters(RevisionConflictFilter)
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Get('runs')
  async list(@CallerDevice() caller: DeviceIdentity | null): Promise<RunListResponse> {
    const identity = required(caller);
    return this.runs.listFor(identity.fleetId, Date.now());
  }

  @Get('runs/:id')
  async find(
    @CallerDevice() caller: DeviceIdentity | null,
    @Param('id') id: string,
  ): Promise<Run> {
    const identity = required(caller);
    const run = await this.runs.find(identity.fleetId, id, Date.now());
    if (run === null) throw new NotFoundException('No such run');
    return run;
  }

  /**
   * Starts a run — or refuses it, before anything spends.
   *
   * A refusal is a 200 carrying `ok: false`, not a 4xx. The mocks draw refusals
   * as first-class screens with a reason and a route out ("Raise the limit",
   * "Run without OpenAI", "Run on Studio Mac instead"), and an error status would
   * push every client into an error path that has none of that.
   */
  @Post('runs')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async start(
    @CallerDevice() caller: DeviceIdentity | null,
    @Body() body: StartRunDto,
  ): Promise<StartRunResponse> {
    const identity = required(caller);
    return this.runs.start(identity.fleetId, identity.deviceId, body, Date.now());
  }

  @Post('runs/:id/stop')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async stop(
    @CallerDevice() caller: DeviceIdentity | null,
    @Param('id') id: string,
  ): Promise<Run> {
    const identity = required(caller);
    const run = await this.runs.cancel(identity.fleetId, id, Date.now());
    if (run === null) throw new NotFoundException('No such run');
    return run;
  }

  /**
   * Forward progress, reported by the executor — and the trigger a Live Activity
   * needs (spec §6).
   *
   * The same shape and the same caller as `runs/:id/questions`: device-
   * authenticated, fleet-scoped, taking member states the contract already
   * models. The ceiling is higher than the question route's because a panel of
   * five reports independently and a run is minutes long, and lower than the
   * read routes' because each call writes.
   */
  @Post('runs/:id/progress')
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  async progress(
    @CallerDevice() caller: DeviceIdentity | null,
    @Param('id') id: string,
    @Body() body: ProgressDto,
  ): Promise<Run> {
    const identity = required(caller);
    const run = await this.runs.progress(identity.fleetId, id, body, Date.now());
    if (run === null) throw new NotFoundException('No such run');
    return run;
  }

  /**
   * Raised by the executor, routed back to whoever started the run.
   *
   * A settled run refuses one, so the 404 names both reasons: an executor that
   * asks a question a moment after the person pressed Stop needs to know to
   * stop asking, and "No such run" alone would send it looking for a bug.
   */
  @Post('runs/:id/questions')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async ask(
    @CallerDevice() caller: DeviceIdentity | null,
    @Param('id') id: string,
    @Body() body: AskQuestionDto,
  ): Promise<{ question: Run['id']; alsoSentTo: string | null }> {
    const identity = required(caller);
    const question = await this.runs.askQuestion(identity.fleetId, id, body, Date.now());
    if (question === null) throw new NotFoundException('No such run, or it has already settled');
    return { question: question.id, alsoSentTo: this.runs.alsoSentTo(question) };
  }

  /**
   * Answers from ANY paired device, attributed to the answerer.
   *
   * Not restricted to the origin: routing the question to the phone as well is
   * pointless if only the Mac may reply. The fleet credential is the
   * authorisation and the guard has already established it.
   */
  @Post('runs/questions/answer')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async answer(
    @CallerDevice() caller: DeviceIdentity | null,
    @Body() body: AnswerQuestionDto,
  ) {
    const identity = required(caller);
    const answered = await this.runs.answerQuestion(
      identity.fleetId,
      identity.deviceId,
      body,
      Date.now(),
    );
    if (answered === null) throw new NotFoundException('No such question');
    return answered;
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}
