import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/ServiceVersionRepo/ServiceVersionRepo';
import { env, WorkerEntrypoint } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { waitForProviderRelease } from '../../../../tests/support/controlledExternalProbe.ts';
import {
  recordReservationWorkFailures,
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';

const isLookup42 = Schema.is(
  Schema.Struct({ userId: Schema.Literal('usr_42') }),
);

/** Delay one Users RPC reply after the release method and its pinned read have finished. */
export class HeldUsernameReplyRepo extends ServiceVersionRepo {
  override async readReleaseApi(
    ...[method, input]: Parameters<ServiceVersionRepo['readReleaseApi']>
  ) {
    const reply = await super.readReleaseApi(method, input);
    if (
      (typeof method === 'string' ? method : method.method) !== 'findUsername'
    )
      return reply;
    if (reply._tag === 'Failure' || !isLookup42(input)) return reply;
    const username = Schema.decodeUnknownSync(Schema.String)(reply.success);
    const key = 'held-findUsername/usr_42/' + crypto.randomUUID();
    await env.PINNED_PROVIDER.put(key, '', {
      customMetadata: { username },
    });
    try {
      await waitForProviderRelease('findUsername/usr_42');
      return reply;
    } finally {
      await env.PINNED_PROVIDER.delete(key);
    }
  }
}

/** Control only the synthetic provider and authored programs in this release. */
export class ExternalDeliveryControls extends WorkerEntrypoint {
  getReservationWorkRequests() {
    return recordReservationWorkRequests;
  }

  refuseReservationWork(reservationId: string) {
    recordReservationWorkFailures.add(reservationId);
  }

  resetExternalDelivery() {
    resetRecordReservationWork();
  }
}

/** Fault the same Repo transaction used by the reservation release. */
export class ExternalDeliveryRepo extends ServiceVersionRepo {
  readonly #activation = crypto.randomUUID();

  readonly #backgroundErrors: string[] = [];

  constructor(...args: ConstructorParameters<typeof ServiceVersionRepo>) {
    super(...args);
    const waitUntil = this.ctx.waitUntil.bind(this.ctx);
    this.ctx.waitUntil = promise =>
      waitUntil(
        promise.catch(error => {
          this.#backgroundErrors.push(String(error));
          if (error instanceof Error && error.cause) {
            this.#backgroundErrors.push(String(error.cause));
          }
          throw error;
        }),
      );
  }

  readBackgroundErrors() {
    return this.#backgroundErrors;
  }

  override async readEvaluatedCommand(
    position: Parameters<ServiceVersionRepo['readEvaluatedCommand']>[0],
  ) {
    const reply = await super.readEvaluatedCommand(position);
    if (
      position.serviceIndex === 1 &&
      (await env.PINNED_PROVIDER.head('hold-original'))
    ) {
      await env.PINNED_PROVIDER.put('reading-original', '');
      while (await env.PINNED_PROVIDER.head('hold-original')) {
        await scheduler.wait(10);
      }
    }
    return reply;
  }

  readonly #inspectionCounts = new Map<string, number>();

  override inspectInvocation(position: IExternalOperationPosition) {
    const count = this.getInspectionCount(position);
    this.#inspectionCounts.set(
      JSON.stringify([position.parentCommandId, position.operationIndex]),
      count + 1,
    );
    return super.inspectInvocation(position);
  }

  getInspectionCount(position: IExternalOperationPosition) {
    return (
      this.#inspectionCounts.get(
        JSON.stringify([position.parentCommandId, position.operationIndex]),
      ) ?? 0
    );
  }

  #heldEnqueueIndex: number | null = null;
  #lostEnqueueReplyIndex: number | null = null;
  readonly #deliveries: {
    assignment: Parameters<ServiceVersionRepo['enqueueInvocation']>[0];
    result: Awaited<
      ReturnType<ServiceVersionRepo['enqueueInvocation']>
    >['result'];
  }[] = [];

  holdEnqueue(index: number | null) {
    this.#heldEnqueueIndex = index;
  }

  setLostEnqueueReplyIndex(index: number | null) {
    this.#lostEnqueueReplyIndex = index;
  }

  getEnqueueDeliveries() {
    return this.#deliveries;
  }

  override async enqueueInvocation(
    input: Parameters<ServiceVersionRepo['enqueueInvocation']>[0],
  ) {
    while (input.enqueueIndex === this.#heldEnqueueIndex) {
      await scheduler.wait(10);
    }
    const reply = await super.enqueueInvocation(input);
    this.#deliveries.push({
      assignment: input,
      result: reply.result,
    });
    if (
      reply.result._tag === 'Success' &&
      input.enqueueIndex === this.#lostEnqueueReplyIndex
    ) {
      throw new Error('Lost enqueue reply');
    }
    return reply;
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
      sql`CREATE TRIGGER fixture_invocation_fault ${sql.raw(operation)} BEGIN SELECT RAISE(ABORT, 'fixture-invocation-${sql.raw(boundary)}'); END`,
    );
  }

  async runInvocationAlarm(at?: number) {
    if (at === undefined) return this.alarm();

    // The pinned Repo reads its own Worker clock when it schedules recovery.
    const now = Date.now;
    Date.now = () => at;
    try {
      await this.alarm();
    } finally {
      Date.now = now;
    }
  }

  readInvocationAlarm() {
    return this.ctx.storage.getAlarm();
  }
}
