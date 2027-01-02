import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

import { isSubscriptionActor } from '../../actor/isSubscriptionActor.ts';
import { AggregateReleaseSchema } from '../../aggregate/AggregateReleaseSchema.ts';
import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { IAnyServiceRelease } from '../../service/types.ts';
import {
  validateAggregateSelectionBinding,
  validateServiceSelectionBinding,
  type ISelectionBindingCheck,
} from '../../system/selectionSubscriptions.ts';
import type { ISelectionDb } from '../makeSelection.ts';
import type { ISelectionBinding } from '../selectionBinding.ts';
import { visibleModels } from '../selectionModels.ts';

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
  return yield* readEnrolledSelection({ db, release, selection: binding });
});

/** Only for a verified binding or its durable selection row in this release.
 * An owner release runs without a local copy of its consumers' declarations. */
export const readEnrolledSelection = Effect.fn('readEnrolledSelection')(
  function* (props: {
    db: ISelectionDb;
    release: IAnyAggregateRelease | IAnyServiceRelease;
    selection: Pick<
      ISelectionBinding,
      | 'actorName'
      | 'actorVersion'
      | 'aggregateName'
      | 'aggregateId'
      | 'serviceName'
    >;
  }) {
    const { db, release, selection } = props;
    const actor = release.actors[selection.actorName];
    if (
      !isSubscriptionActor(actor) ||
      actor.version !== selection.actorVersion
    ) {
      return yield* makeZerospinError('selection-binding-mismatch');
    }
    const { exposedModels } = actor;
    const identity: Readonly<Record<string, string>> = Schema.is(
      AggregateReleaseSchema,
    )(release)
      ? { serviceName: selection.serviceName }
      : {
          aggregateName: selection.aggregateName,
          aggregateId: selection.aggregateId,
        };
    return yield* readSelectedResources({
      db,
      models: visibleModels(release),
      exposedModels,
      selections: pick(actor.capturedSelections, Object.keys(exposedModels)),
      identity,
    });
  },
);
