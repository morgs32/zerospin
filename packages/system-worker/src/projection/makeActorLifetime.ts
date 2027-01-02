import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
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
};

const lifetimeKey = 'actor-lifetime';
type ILifetime = 'enrolling' | 'subscribed';

export function makeActorLifetime<R>(props: {
  storage: Pick<DurableObjectStorage, 'kv'>;
  recovery: IRecoveryRegistry<R>;
  actor: IActor;
  enrollment: {
    status(): IActorInitializationStatus;
    start(): Effect.Effect<void>;
  };
  checkpoint(): IResourceBranchCheckpoint;
  versionChain: Effect.Effect<ISource, unknown, R>;
}) {
  const { kv } = props.storage;
  const pending = () =>
    kv.get<ILifetime>(lifetimeKey) === 'enrolling' &&
    props.enrollment.status().status !== 'failed';

  props.recovery.register(
    'enrollActorFeed',
    Effect.gen(function* () {
      if (!pending()) return;
      if (props.enrollment.status().status !== 'ready') {
        yield* props.enrollment.start();
        return;
      }
      const chain = yield* props.versionChain;
      const { actorName, actorVersion, identity } = props.actor;
      yield* Effect.promise(() =>
        chain.enrollActorFromImportedCheckpoint({
          actorName,
          actorVersion,
          identity,
          checkpoint: props.checkpoint(),
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      kv.put(lifetimeKey, 'subscribed' satisfies ILifetime);
    }),
    pending,
  );

  return {
    ensure: Effect.fn('ActorLifetime.ensure')(function* () {
      const lifetime = kv.get<ILifetime>(lifetimeKey);
      if (lifetime === 'subscribed') return;
      if (lifetime === undefined) {
        yield* props.recovery.commitWithRecovery(
          Effect.sync(() => {
            if (kv.get(lifetimeKey) === undefined) {
              kv.put(lifetimeKey, 'enrolling' satisfies ILifetime);
            }
          }),
        );
      }
      // Persist the start promptly. Recovery can repeat it after an interruption.
      yield* props.enrollment.start();
    }),
  };
}
