import { mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { makeQueryDbVersion } from './make/makeQueryDbVersion.ts';
import type { ISelectionModel } from './makeSelectionContract.ts';
import { selectionCommandName } from './selectionInput.ts';
import { selectionSource, type INamespaces } from './selectionModels.ts';
import type { IAnyModels } from './types.ts';

export function selectionGroups(props: {
  subscriptions: INamespaces;
  system:
    | IAnyAggregateRelease['actors'][string]
    | IAnyServiceRelease['actors'][string]
    | undefined;
}) {
  const { subscriptions, system } = props;
  const groups: Record<string, Record<string, ISelectionModel>> = Object.create(
    null,
  );
  mapValues(subscriptions, (models, namespace) => {
    const command = selectionCommandName(namespace);
    if (Object.hasOwn(system?.guards ?? {}, command)) {
      throw new Error(`Subscription reserves command ${command}`);
    }
    const selection: Record<string, ISelectionModel> = Object.create(null);
    mapValues(models, (model, key) => {
      const { modelName } = model;
      const exposed = selectionSource(model);
      if (!exposed) throw new Error(`Missing subscription model ${modelName}`);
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
      selection[key] = { model, exposed };
    });
    groups[command] = selection;
  });
  return groups;
}

// Removing the final subscription can restore an authored System Actor. The
// earlier augmented Actor already occupies the original version in the registry.
export function needsSelectionActor(
  subscriptions: INamespaces,
  system: object | undefined,
  previous: IAnyAggregateRelease | IAnyServiceRelease | undefined,
) {
  return (
    Object.keys(subscriptions).length > 0 ||
    (system !== undefined &&
      previous !== undefined &&
      Object.keys(previous.subscriptions).length > 0)
  );
}

/** Preserve authored grants and add unrestricted access to the subscribed rows. */
export function selectionActorProps(props: {
  system:
    | IAnyAggregateRelease['actors'][string]
    | IAnyServiceRelease['actors'][string]
    | undefined;
  version: number;
  previousVersion: number | undefined;
  selected: IAnyModels;
  generated: IAnyContracts;
}) {
  const { system, version, selected, generated } = props;
  const db = makeQueryDbVersion({
    models: { ...system?.db.models, ...selected },
  });
  return {
    version:
      props.previousVersion === undefined
        ? (system?.version ?? version)
        : Math.max(version, system?.version ?? 0, props.previousVersion + 1),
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
