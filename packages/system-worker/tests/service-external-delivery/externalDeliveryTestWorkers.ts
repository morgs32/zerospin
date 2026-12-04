import { ServiceVersionRepo } from '@zerospin/owner-release-worker/ServiceVersionRepo/ServiceVersionRepo';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';

import {
  reservationWorkEvaluations,
  resetReservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationWorkFailures,
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';

import {
  externalProbeControls,
  externalProbePayloadBuilds,
  holdExternalProbeDeadlines,
  resetExternalProbeControls,
} from './externalProbeControls.ts';

/** Control only the synthetic provider and authored programs in this release. */
export class ExternalDeliveryControls extends WorkerEntrypoint {
  getProbeAttempts() {
    return externalProbeControls.map(({ attempt }) => attempt);
  }

  getProbePayloadBuilds() {
    return externalProbePayloadBuilds;
  }

  holdProbeDeadlines() {
    holdExternalProbeDeadlines();
  }

  releaseProbeFinalizer(reservationId: string) {
    const control = externalProbeControls.find(
      ({ attempt }) => attempt.payload.reservationId === reservationId,
    );
    if (control === undefined || !control.attempt.finalizing) {
      throw new Error('Probe finalizer is not waiting');
    }
    control.finalizerReleased = true;
  }

  getReservationWorkRequests() {
    return recordReservationWorkRequests;
  }

  getReservationWorkEvaluations() {
    return reservationWorkEvaluations;
  }

  refuseReservationWork(reservationId: string) {
    recordReservationWorkFailures.add(reservationId);
  }

  resetExternalDelivery() {
    resetExternalProbeControls();
    resetRecordReservationWork();
    resetReservationWorkEvaluations();
  }
}

/** Fault the same Repo transaction used by the reservation release. */
export class ExternalDeliveryRepo extends ServiceVersionRepo {
  readonly #activation = crypto.randomUUID();

  #holdParentEvaluation = false;
  readonly #backgroundErrors: string[] = [];

  constructor(...args: ConstructorParameters<typeof ServiceVersionRepo>) {
    super(...args);
    const waitUntil = this.ctx.waitUntil.bind(this.ctx);
    this.ctx.waitUntil = promise =>
      waitUntil(
        promise.catch(error => {
          this.#backgroundErrors.push(String(error));
          throw error;
        }),
      );
  }

  readBackgroundErrors() {
    return this.#backgroundErrors;
  }

  holdParentEvaluation(hold: boolean) {
    this.#holdParentEvaluation = hold;
  }

  override async awaitEvaluatedCommand(props: { serviceIndex: number }) {
    if (props.serviceIndex === 1) {
      while (this.#holdParentEvaluation) await scheduler.wait(5);
    }
    return super.awaitEvaluatedCommand(props);
  }

  getActivationId() {
    return this.#activation;
  }

  setInvocationFault(boundary: 'claim' | 'outcome' | 'submission' | null) {
    this.db.run(sql`DROP TRIGGER IF EXISTS fixture_invocation_fault`);
    if (boundary === null) return;
    const operation = {
      claim:
        "BEFORE UPDATE OF status ON externalInvocations WHEN OLD.status = 'queued' AND NEW.status = 'running'",
      outcome:
        "BEFORE UPDATE OF externalOutcome ON externalInvocations WHEN NEW.status = 'observed'",
      submission:
        "BEFORE UPDATE OF submission ON externalInvocations WHEN NEW.status = 'submitting'",
    }[boundary];
    this.db.run(
      sql`CREATE TRIGGER fixture_invocation_fault ${sql.raw(operation)} BEGIN SELECT RAISE(ABORT, 'fixture-invocation-fault'); END`,
    );
  }

  runInvocationAlarm() {
    return this.alarm();
  }

  readInvocationAlarm() {
    return this.ctx.storage.getAlarm();
  }

  setObservationCommitFault(enabled: boolean) {
    if (enabled) {
      this.db.run(sql`
        CREATE TRIGGER fixture_external_commit BEFORE INSERT ON serviceVersionChainOutbox
        WHEN NEW.commandName = 'recordReservationObservation'
        BEGIN SELECT RAISE(ABORT, 'fixture-external-commit'); END
      `);
    } else {
      this.db.run(sql`DROP TRIGGER fixture_external_commit`);
    }
  }
}
