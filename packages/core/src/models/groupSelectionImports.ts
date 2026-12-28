import { mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { makeQueryDbVersion } from './make/makeQueryDbVersion.ts';
import type { ISelectionModel } from './makeSelectionContract.ts';
import { selectionCommandName } from './selectionInput.ts';
import type { IAnyModels, IModel } from './types.ts';

/** Reserve a single command per declared namespace after checking authored grants. */
export function groupSelectionImports(props: {
  imports: IAnyModels;
  system:
    | IAnyAggregateRelease['actors'][string]
    | IAnyServiceRelease['actors'][string]
    | undefined;
  contracts: IAnyContracts;
  extensions: Readonly<Record<string, unknown>>;
  getSource: (
    model: IModel,
  ) => { namespace: string; model: IModel } | undefined;
}) {
  const { imports, system, contracts, extensions, getSource } = props;
  const groups: Record<string, Record<string, ISelectionModel>> = Object.create(
    null,
  );
  mapValues(imports, (model, name) => {
    const source = getSource(model);
    if (!source || name !== model.modelName) {
      throw new Error(`Selection import ${name} must name its imported model`);
    }
    if (system && Object.hasOwn(system.db.models, name)) {
      const selection = system.selections[name];
      if (
        system.db.models[name] !== model ||
        (selection && Object.keys(selection.options).length)
      ) {
        throw new Error(
          `Selection import ${name} requires an unrestricted System selection`,
        );
      }
    }
    const command = selectionCommandName(source.namespace);
    if (
      Object.hasOwn(contracts, command) ||
      Object.hasOwn(extensions, command) ||
      Object.hasOwn(system?.guards ?? {}, command)
    ) {
      throw new Error(`Selection import reserves command ${command}`);
    }
    const selection = (groups[command] ??= Object.create(null));
    selection[name] = { model, exposed: source.model };
  });
  return groups;
}

/** Reuse the canonical grant only while every imported model is unchanged. */
export function inheritedSelectionContract<
  CONTRACT extends IAnyContracts[string],
>(contract: CONTRACT | undefined, selection: Record<string, ISelectionModel>) {
  if (!contract) return undefined;
  const models = Object.values(selection);
  return Object.keys(contract.models).length === models.length &&
    models.every(
      ({ model }) => contract.models[model.modelName]?.model === model,
    )
    ? contract
    : undefined;
}

/** Preserve authored grants and add unrestricted access to the imported rows. */
export function selectionActorProps(props: {
  system:
    | IAnyAggregateRelease['actors'][string]
    | IAnyServiceRelease['actors'][string]
    | undefined;
  version: number;
  imports: IAnyModels;
  generated: IAnyContracts;
}) {
  const { system, version, imports, generated } = props;
  const db = makeQueryDbVersion({
    models: { ...system?.db.models, ...imports },
  });
  return {
    version: system?.version ?? version,
    db,
    selections: {
      ...mapValues(imports, model => db.findMany(model)),
      ...system?.selections,
    },
    contracts: { ...system?.contracts, ...generated },
    guards: system?.guards ?? {},
    deprecated: system?.deprecated ?? { contracts: {} },
  };
}
