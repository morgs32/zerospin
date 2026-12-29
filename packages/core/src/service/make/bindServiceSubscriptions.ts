import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  constructServiceActor,
  ServiceActorReleaseSchema,
} from '../../actor/constructActor.ts';
import { defineServiceContract } from '../../contracts/defineServiceContract.ts';
import type { IAnyContracts } from '../../contracts/types.ts';
import { validateSubscriptionModels } from '../../declaration/subscriptions.ts';
import { makeSelectionContract } from '../../models/makeSelectionContract.ts';
import { prefixId } from '../../models/prefixId.ts';
import {
  needsSelectionActor,
  selectionActorProps,
  selectionGroups,
} from '../../models/selectionGroups.ts';
import type { INamespaces } from '../../models/selectionModels.ts';
import type { IAnyModels } from '../../models/types.ts';
import type { IAnyServiceRelease } from '../types.ts';

/** Compile grants after author validation so only the framework can write subscribed models. */
export function bindServiceSubscriptions(props: {
  version: number;
  subscriptions: INamespaces;
  selected: IAnyModels;
  models: IAnyModels;
  actors: IAnyServiceRelease['actors'];
  contracts: IAnyContracts;
  extensions: IAnyServiceRelease['extensions'];
  previous: IAnyServiceRelease | undefined;
  inherited: {
    system: IAnyServiceRelease['actors'][string] | undefined;
    contracts: Readonly<Record<string, IAnyContracts[string] | undefined>>;
  };
}) {
  const {
    actors,
    contracts,
    extensions,
    selected,
    subscriptions,
    models,
    previous,
    inherited,
    version,
  } = props;
  validateSubscriptionModels({
    owned: models,
    selected,
    contracts,
    extensions,
  });
  const system = actors.system;
  if (!needsSelectionActor(subscriptions, system, previous)) {
    return { models, actors, contracts };
  }
  const groups = selectionGroups({ subscriptions, system });
  const generated = mapValues(
    groups,
    (selection, command) =>
      inherited.contracts[command] ??
      makeSelectionContract({
        version,
        definition: defineServiceContract(command),
        selection,
        // Identical IDs from two different Aggregates must never overlap.
        initialWhere: aggregateId => ({ aggregateId: { eq: aggregateId } }),
        address: (model, id, aggregateId) => ({
          resourceId: prefixId(
            model,
            `${aggregateId.length}:${aggregateId}${id}`,
          ),
          fields: { aggregateId, resourceId: id },
        }),
      }),
  );
  return {
    models: { ...models, ...selected },
    actors: {
      ...actors,
      system:
        inherited.system ??
        Schema.decodeUnknownSync(ServiceActorReleaseSchema)(
          constructServiceActor(
            'system',
            selectionActorProps({
              system,
              version,
              previousVersion: previous?.actors.system?.version,
              selected,
              generated,
            }),
            system,
          ),
        ),
    },
    contracts: { ...contracts, ...generated },
  };
}
