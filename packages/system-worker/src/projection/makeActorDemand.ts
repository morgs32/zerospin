import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { ImportedActorEnrollment } from '../resourceBranch/ImportedActorEnrollment.js';
import type { IResourceBranchCheckpoint } from '../resourceBranch/resourceBranch.js';

import type { IActorInitializationStatus } from './makeActorEnrollment.js';

type IActor = Omit<typeof ImportedActorEnrollment.Type, 'checkpoint'>;
type ISource = {
  enrollActorFromImportedCheckpoint(
    input: typeof ImportedActorEnrollment.Type,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  withdrawActorSubscription(
    input: IActor,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
};

type IMembershipDemand = { wanted: boolean; through: number };

const membership = 'actor-demand/membership';
const explicitSessions = 'actor-demand/sessions';
const sessionPrefix = 'actor-demand/session/';
const applied = 'actor-demand/applied';

/** Each trusted connection owns one demand record. The Actor checkpoint outlives them all. */
export function makeActorDemand<R>(props: {
  storage: Pick<DurableObjectStorage, 'kv'>;
  recovery: IRecoveryRegistry<R>;
  declaresMembership(): boolean;
  actor: IActor;
  enrollment: {
    status(): IActorInitializationStatus;
    start(): Effect.Effect<void, unknown>;
  };
  checkpoint(): IResourceBranchCheckpoint;
  materializedIndex(): number;
  versionChain: Effect.Effect<ISource, unknown, R>;
}) {
  const { kv } = props.storage;
  const { actorName, actorVersion, identity } = props.actor;
  const actor = { actorName, actorVersion, identity };
  const hasDemand = () => {
    const member = kv.get<IMembershipDemand>(membership);
    return (
      (member !== undefined &&
        (member.wanted || props.materializedIndex() < member.through)) ||
      !kv.list({ prefix: sessionPrefix, limit: 1 })[Symbol.iterator]().next()
        .done
    );
  };
  const managed = () =>
    props.declaresMembership() || kv.get(explicitSessions) === true;
  const active = () => !managed() || hasDemand();

  props.recovery.register(
    'reconcileActorDemand',
    Effect.gen(function* () {
      const desired = hasDemand();
      const status = props.enrollment.status().status;
      if (status === 'failed') return;
      if (status === 'initializing') {
        if (desired) yield* props.enrollment.start();
        return;
      }

      // Keep a retry pending before either RPC. A lost stop reply must not make
      // a subsequent start look applied just because it matches the old marker.
      kv.delete(applied);
      const chain = yield* props.versionChain;
      yield* Effect.promise(() =>
        desired
          ? chain.enrollActorFromImportedCheckpoint({
              ...actor,
              checkpoint: props.checkpoint(),
            })
          : chain.withdrawActorSubscription(actor),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      kv.put(applied, desired);
    }),
    () =>
      managed() &&
      props.enrollment.status().status !== 'failed' &&
      (props.enrollment.status().status === 'ready'
        ? kv.get(applied) !== hasDemand()
        : hasDemand()),
  );

  return {
    active,
    requireDemand: () =>
      active() ? Effect.void : makeZerospinError('actor-demand-inactive'),
    setMembership: (wanted: boolean, through: number) =>
      props.recovery.commitWithRecovery(
        Effect.sync(() => {
          const previous = kv.get<IMembershipDemand>(membership);
          if (previous === undefined || previous.through < through) {
            kv.put(membership, { wanted, through } satisfies IMembershipDemand);
          }
        }),
      ),
    setSession: (connectionId: string, wanted: boolean) =>
      props.recovery.commitWithRecovery(
        Effect.sync(() => {
          kv.put(explicitSessions, true);
          if (wanted) kv.put(sessionPrefix + connectionId, true);
          else kv.delete(sessionPrefix + connectionId);
        }),
      ),
  };
}
