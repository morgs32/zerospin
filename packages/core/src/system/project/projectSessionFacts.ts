import { encodeShape } from '@zerospin/shapes';

import { assertOrdinaryContracts } from '../../contracts/externalContract.ts';
import type { IContractRelease } from '../../contracts/types.ts';
import { protectedKeys } from '../../identity/makeIdentity.ts';
import { isLimitedModel } from '../../models/make/makeLimitedModel.ts';
import type { IAnyModels } from '../../models/types.ts';

import { projectSortedRecord } from './projectSortedRecord.ts';

export function projectSessionSourceNames(
  models: IAnyModels,
  selected: IAnyModels | undefined,
) {
  return selected
    ? Object.keys(models)
        .filter(name => Object.hasOwn(selected, name))
        .sort()
    : [];
}

export function projectSessionModels(
  models: IAnyModels,
  sourceModels: readonly string[],
) {
  return projectSortedRecord(models, model => ({
    modelName: model.modelName,
    version: model.version,
    // A limited subscription shares the same name and version as the owned model.
    ...(sourceModels.includes(model.modelName) && isLimitedModel(model)
      ? { projectedShape: encodeShape(model.propertiesShape) }
      : {}),
  }));
}

/** The selected ordinary declaration is the public lock's authority. */
export function projectSessionContracts(
  contracts: Readonly<
    Record<
      string,
      Pick<IContractRelease, 'commandName' | 'version' | 'external' | 'payload'>
    >
  >,
) {
  assertOrdinaryContracts(contracts, 'Session selection');
  return projectSortedRecord(contracts, contract => {
    const fields = protectedKeys(contract.payload);
    const selection = {
      commandName: contract.commandName,
      version: contract.version,
    };
    return fields.length ? { ...selection, protectedKeys: fields } : selection;
  });
}
