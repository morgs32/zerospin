import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IFanoutQueue } from '../../makeFanoutQueue/makeFanoutQueue.js';
import { ImportedActorEnrollment } from '../ImportedActorEnrollment.js';

/** An owner resource commit may precede publication. Only first enrollment may start ahead. */
export const enrollActorFromImportedCheckpoint = Effect.fn(
  'enrollActorFromImportedCheckpoint',
)(function* <E>(props: {
  enrollment: typeof ImportedActorEnrollment.Type;
  resolveActor(actorName: string): Effect.Effect<{ version: number }, E>;
  insertSubscriber(
    actorName: string,
    userId: string,
    acknowledgedIndex: number,
  ): void;
  fanout: Pick<IFanoutQueue, 'wake' | 'producerLease'>;
}) {
  const { actorName, userId, actorVersion, checkpoint } =
    yield* Schema.decodeUnknownEffect(ImportedActorEnrollment)(
      props.enrollment,
    ).pipe(
      mapParseError({
        code: 'fanout-subscriber-index-invalid',
        prefix: 'Invalid actor enrollment',
      }),
    );
  const actor = yield* props.resolveActor(actorName);
  if (actor.version !== actorVersion) {
    return yield* makeZerospinError('actor-version-unsupported');
  }
  yield* props.fanout.producerLease;
  props.insertSubscriber(actorName, userId, checkpoint.caughtUpThrough);
  yield* props.fanout.wake();
}, Effect.scoped);
