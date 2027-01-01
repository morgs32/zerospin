import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { ActorScheduleSchema } from '../contracts/CommandSchema.ts';

import type { IAnyActorRelease } from './types.ts';

/** A scheduled command carries the full portable identity of its Actor Repo. */
export const decodeScheduledActorIdentity = Effect.fn(
  'decodeScheduledActorIdentity',
)(function* (
  actor: IAnyActorRelease<'aggregate' | 'service'>,
  schedule: typeof ActorScheduleSchema.Type,
) {
  const { ownerWide, authentication } = actor;
  const shape = ownerWide?.identityShape ?? authentication?.identity;
  if (
    !shape ||
    (ownerWide && !isEqual(ownerWide.identity, schedule.identity))
  ) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  return yield* Schema.decodeUnknownEffect(
    makeShapeCodecs(shape).portableCompleteCodec,
  )(schedule.identity, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'actor-capability-mismatch',
      prefix: 'Invalid scheduled Actor identity',
    }),
  );
});
