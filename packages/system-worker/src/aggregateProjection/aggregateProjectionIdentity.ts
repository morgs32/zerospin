import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';

export const ProjectionValues = Schema.Record(Schema.String, Schema.String);

/** The Aggregate address supplies aggregateId. One remaining field fits the existing subscriber key. */
export const projectionField = Effect.fn('projectionField')(function* (
  actor: Pick<IAnyAggregateActorRelease, 'capturedSelections' | 'session'>,
) {
  let field: string | undefined;
  for (const selection of Object.values(actor.capturedSelections)) {
    if (
      !Object.hasOwn(
        actor.session?.exposedModels ?? {},
        selection.model.modelName,
      )
    ) {
      continue;
    }
    for (const binding of selection.query.bindings) {
      if (binding.type !== 'identity' || binding.name === 'aggregateId') {
        continue;
      }
      if (field !== undefined && field !== binding.name) {
        return yield* makeZerospinError(
          'aggregate-projection-multiple-fields-unsupported',
        );
      }
      field = binding.name;
    }
  }
  return field;
});

/** The Actor and release already scope this key. An unfiltered view has one subscriber. */
export function aggregateProjectionIdentity(
  claims: IAggregateActorSessionAdmission['claims'],
): string;
export function aggregateProjectionIdentity(
  claims: Readonly<Record<string, unknown>>,
): string | undefined;
export function aggregateProjectionIdentity(
  claims: Readonly<Record<string, unknown>>,
) {
  if (typeof claims.userId === 'string') return claims.userId;
  if (!Schema.is(ProjectionValues)(claims.projection)) return;
  const values = Object.values(claims.projection);
  if (!values.length) return 'shared';
  return values.length === 1 ? values[0] : undefined;
}
