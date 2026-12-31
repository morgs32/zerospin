import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;
type IActivation = NonNullable<IActor['ownerWide']>;

/** The release declares permanent owner-wide demand. Store only the acknowledgement of handing it off. */
export function makeOwnerWideActivation<R>(props: {
  storage: Pick<DurableObjectStorage, 'kv' | 'sync'>;
  recovery: IRecoveryRegistry<R>;
  actors(): Readonly<Record<string, IActor>>;
  start(key: {
    actorName: string;
    actorVersion: number;
    identity: IActivation['identity'];
  }): Effect.Effect<void, unknown, R>;
}) {
  const pending = () =>
    Object.values(props.actors()).flatMap(actor => {
      if (!actor.ownerWide) return [];
      const identityKey = canonicalSessionIdentity(actor.ownerWide.identity);
      const marker = `owner-wide-actor:${actor.name}@${actor.version}:${identityKey}`;
      if (props.storage.kv.get(marker) === true) return [];
      return [
        {
          marker,
          actorName: actor.name,
          actorVersion: actor.version,
          identity: actor.ownerWide.identity,
        },
      ];
    });

  props.recovery.register(
    'activateOwnerWideActors',
    Effect.gen(function* () {
      const results = yield* Effect.forEach(
        pending(),
        ({ marker, ...key }) =>
          Effect.exit(
            Effect.gen(function* () {
              // A lost reply repeats the same idempotent request. The Actor Repo arms
              // enrollment recovery before returning, independently of this alarm.
              yield* props.start(key);
              props.storage.kv.put(marker, true);
              yield* Effect.promise(() => props.storage.sync());
            }),
          ),
        { concurrency: 8 },
      );
      for (const result of results) {
        if (Exit.isFailure(result))
          return yield* Effect.failCause(result.cause);
      }
    }),
    () => pending().length > 0,
  );

  return Effect.suspend(() =>
    pending().length > 0
      ? props.recovery.commitWithRecovery(Effect.void)
      : Effect.void,
  );
}
