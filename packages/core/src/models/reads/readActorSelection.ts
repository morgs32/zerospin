import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

import { AggregateReleaseSchema } from '../../aggregate/AggregateReleaseSchema.ts';
import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { IAnyServiceRelease } from '../../service/types.ts';
import {
  validateAggregateSelectionBinding,
  validateServiceSelectionBinding,
  type ISelectionBindingCheck,
} from '../../system/selectionSubscriptions.ts';
import type { ISelectionDb } from '../makeSelection.ts';

import { readSelectedResources } from './readSelectedResources.ts';

/** Resolve the declared subscription against both verified addresses before reading any rows. */
export const readActorSelection = Effect.fn('readActorSelection')(function* (
  props: ISelectionBindingCheck & {
    db: ISelectionDb;
    release: IAnyAggregateRelease | IAnyServiceRelease;
  },
) {
  const { db, release, key } = props;
  const aggregate = Schema.is(AggregateReleaseSchema)(release);
  if (
    aggregate
      ? release.name !== key.aggregateName ||
        release.version !== key.aggregateVersion
      : release.name !== key.serviceName ||
        release.version !== key.serviceVersion
  ) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const binding = yield* aggregate
    ? validateAggregateSelectionBinding(props)
    : validateServiceSelectionBinding(props);
  const actor = release.actors[binding.actorName];
  if (!actor?.publication || actor.version !== binding.actorVersion) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const { exposedModels } = actor.publication;
  return yield* readSelectedResources({
    db,
    models: release.models,
    exposedModels,
    selections: pick(actor.capturedSelections, Object.keys(exposedModels)),
    identity: { aggregateId: key.aggregateId },
  });
});
