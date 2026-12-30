import { mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { makeResolvedQueryDb } from './make/makeQueryDbVersion.ts';
import { selectionCommandName } from './selectionInput.ts';
import type { ISubscriptionGroups } from './selectionModels.ts';
import type { IAnyModels } from './types.ts';

export function selectionGroups(props: {
  modelsByPublisher: ISubscriptionGroups;
  system:
    | IAnyAggregateRelease['actors'][string]
    | IAnyServiceRelease['actors'][string]
    | undefined;
}) {
  const { modelsByPublisher, system } = props;
  const groups: Record<string, IAnyModels> = Object.create(null);
  mapValues(modelsByPublisher, (models, actorName) => {
    const command = selectionCommandName(actorName);
    if (Object.hasOwn(system?.guards ?? {}, command)) {
      throw new Error(`Subscription reserves command ${command}`);
    }
    mapValues(models, model => {
      const { modelName } = model;
      if (system && Object.hasOwn(system.db.models, modelName)) {
        const query = system.selections[modelName];
        if (
          system.db.models[modelName] !== model ||
          (query && Object.keys(query.options).length)
        ) {
          throw new Error(
            `Subscribed model ${modelName} requires an unrestricted System selection`,
          );
        }
      }
    });
    groups[command] = models;
  });
  return groups;
}

// Removing the final subscription can restore an authored System Actor. The
// earlier augmented Actor already occupies the original version in the registry.
export function needsSelectionActor(
  modelsByPublisher: ISubscriptionGroups,
  system: object | undefined,
  previous: IAnyAggregateRelease | IAnyServiceRelease | undefined,
) {
  return (
    Object.keys(modelsByPublisher).length > 0 ||
    (system !== undefined &&
      previous !== undefined &&
      Object.keys(previous.subscriptions).length > 0)
  );
}

/** Preserve authored grants and add unrestricted access to the subscribed rows. */
export function selectionActorProps(
  props: {
    system:
      | IAnyAggregateRelease['actors'][string]
      | IAnyServiceRelease['actors'][string]
      | undefined;
    version: number;
    previousVersion: number | undefined;
    generated: IAnyContracts;
  } & (
    | { serviceModels: IAnyModels; aggregateModels?: never }
    | { aggregateModels: IAnyModels; serviceModels?: never }
  ),
) {
  const {
    system,
    version,
    previousVersion,
    serviceModels,
    aggregateModels,
    generated,
  } = props;
  const selected = serviceModels ?? aggregateModels;
  const db = makeResolvedQueryDb({
    models: { ...system?.db.models, ...selected },
    serviceModels,
    aggregateModels,
  });
  return {
    version:
      previousVersion === undefined
        ? (system?.version ?? version)
        : Math.max(version, system?.version ?? 0, previousVersion + 1),
    db,
    selections: {
      ...mapValues(selected, model => db.findMany(model)),
      ...system?.selections,
    },
    contracts: { ...system?.contracts, ...generated },
    guards: system?.guards ?? {},
    deprecated: system?.deprecated ?? { contracts: {} },
  };
}
