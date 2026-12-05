import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import type { IReleaseApiMethods } from '@zerospin/core/systemApi/IReleaseApiRpc';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/ServiceVersionRepo/ServiceVersionRepo';
import { env, RpcTarget, WorkerEntrypoint } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import {
  recordReservationWorkFailures,
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';

import {
  externalProbeAttempts,
  externalProbeFailurePayloadBuilds,
  externalProbePayloadBuilds,
  resetExternalProbeControls,
} from './externalProbeControls.ts';

const isLookup42 = Schema.is(
  Schema.Struct({ userId: Schema.Literal('usr_42') }),
);

/** Delay one Users RPC reply after the release method and its pinned read have finished. */
export class HeldUsernameReplyRepo extends ServiceVersionRepo {
  override getReleaseApi(methods?: readonly string[]) {
    const api = super.getReleaseApi(methods);
    const findUsername = api.findUsername;
    if (!findUsername) return api;
    return new (class extends RpcTarget {
      readonly [method: string]: IReleaseApiMethods[string];

      async findUsername(input: unknown) {
        const reply = await findUsername.call(api, input);
        if (reply.result._tag === 'Failure' || !isLookup42(input)) return reply;
        const username = Schema.decodeUnknownSync(Schema.String)(
          reply.result.success,
        );
        const key = 'held-findUsername/usr_42/' + crypto.randomUUID();
        await env.PINNED_PROVIDER.put(key, '', {
          customMetadata: { username },
        });
        try {
          const deadline = Date.now() + 70_000;
          while (
            !(await env.PINNED_PROVIDER.head('release/findUsername/usr_42'))
          ) {
            if (Date.now() >= deadline) {
              throw new Error('Timed out holding findUsername for usr_42');
            }
            await scheduler.wait(100);
          }
          return reply;
        } finally {
          await env.PINNED_PROVIDER.delete(key);
        }
      }
    })();
  }
}

/** Control only the synthetic provider and authored programs in this release. */
export class ExternalDeliveryControls extends WorkerEntrypoint {
  getProbeAttempts() {
    return externalProbeAttempts;
  }

  getProbePayloadBuilds() {
    return externalProbePayloadBuilds;
  }

  getProbeFailurePayloadBuilds() {
    return externalProbeFailurePayloadBuilds;
  }

  getReservationWorkRequests() {
    return recordReservationWorkRequests;
  }

  refuseReservationWork(reservationId: string) {
    recordReservationWorkFailures.add(reservationId);
  }

  resetExternalDelivery() {
    resetExternalProbeControls();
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
          throw error;
        }),
      );
  }

  readBackgroundErrors() {
    return this.#backgroundErrors;
  }

  #holdParentEvaluation = false;
  readonly #completedEvaluations: number[] = [];

  holdParentEvaluation(hold: boolean) {
    this.#holdParentEvaluation = hold;
  }

  getCompletedEvaluations() {
    return this.#completedEvaluations;
  }

  override async awaitEvaluatedCommand(props: { serviceIndex: number }) {
    const result = await super.awaitEvaluatedCommand(props);
    while (props.serviceIndex === 1 && this.#holdParentEvaluation) {
      await scheduler.wait(10);
    }
    this.#completedEvaluations.push(props.serviceIndex);
    return result;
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
      sql`CREATE TRIGGER fixture_invocation_fault ${sql.raw(operation)} BEGIN SELECT RAISE(ABORT, 'fixture-invocation-fault'); END`,
    );
  }

  runInvocationAlarm() {
    return this.alarm();
  }

  readInvocationAlarm() {
    return this.ctx.storage.getAlarm();
  }
}
