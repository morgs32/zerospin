import type { ITypeError } from '@zerospin/shapes';
import { mapValues } from 'es-toolkit';

import {
  hasSharedProgram,
  isOrdinaryContract,
  isServiceContract,
} from '../contracts/make/constructContractRelease.ts';
import type { IAggregateContractExtension } from '../contracts/makeAggregateContractExtension.ts';
import type { IServiceContractExtension } from '../contracts/makeServiceContractExtension.ts';
import { getOperationLeaves } from '../contracts/operationSchema.ts';
import { assertReadProjection } from '../contracts/readProjection.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';
import type { IAnyModels } from '../models/types.ts';

import type { IOrdinaryExecution } from './executionContracts.ts';

type IRecordingExtension<
  CONTRACT extends IContractRelease,
  EXTENSION,
> = '__recordsOperations' extends keyof EXTENSION
  ? [EXTENSION] extends [
      { readonly source: CONTRACT; readonly __recordsOperations?: true },
    ]
    ? true
    : false
  : false;

type ICommandsWithoutWork<CONTRACT, EXTENSIONS> =
  CONTRACT extends IContractRelease
    ? NonNullable<CONTRACT['__callbackTypes']>['hasSharedProgram'] extends true
      ? never
      : EXTENSIONS extends Record<CONTRACT['commandName'], infer EXTENSION>
        ? IRecordingExtension<CONTRACT, EXTENSION> extends true
          ? never
          : CONTRACT['commandName']
        : CONTRACT['commandName']
    : never;

export type IRequireRecordingExtensions<
  INVENTORY extends IOrdinaryExecution,
  EXTENSIONS,
  INHERITED_EXTENSIONS = {},
  CONTRACTS = INVENTORY['contracts'],
  MISSING extends string = ICommandsWithoutWork<
    CONTRACTS,
    Omit<INHERITED_EXTENSIONS, keyof EXTENSIONS> & EXTENSIONS
  >,
> = [MISSING] extends [never]
  ? [ICommandsWithoutWork<CONTRACTS, INHERITED_EXTENSIONS>] extends [never]
    ? unknown
    : { extensions: unknown }
  : {
      extensions: ITypeError<`Contract ${MISSING} requires an exact recording extension`>;
    };

export function validateContractExtensions(
  extensions: Readonly<
    Record<string, IServiceContractExtension | IAggregateContractExtension>
  >,
  contracts: IAnyContracts,
  models: IAnyModels,
) {
  mapValues(extensions, (extension, commandName) => {
    if (
      commandName !== extension.source.commandName ||
      contracts[commandName] !== extension.source ||
      extension.source.continues !== undefined
    ) {
      throw new Error(
        `Extension ${commandName} must bind the owner's exact source contract`,
      );
    }
    const projectedModels = new Set(Object.keys(extension.models));
    mapValues(extension.models, (projection, modelName) =>
      assertReadProjection({
        projection,
        projectedModels,
        model: models[modelName],
        context: `Extension ${commandName}`,
      }),
    );
    for (const operation of getOperationLeaves(extension.operations)) {
      if (
        'model' in operation &&
        models[operation.model.modelName] !== operation.model
      ) {
        throw new Error(
          `Extension operation model ${operation.model.modelName} must belong to its owner release`,
        );
      }
      if (
        'family' in operation &&
        !('destination' in operation) &&
        (operation.family === 'service') !== isServiceContract(extension.source)
      ) {
        throw new Error(
          'External operations must belong to the source contract family',
        );
      }
    }
  });

  mapValues(contracts, (contract, name) => {
    if (
      isOrdinaryContract(contract) &&
      !hasSharedProgram(contract) &&
      !Object.hasOwn(extensions, name)
    ) {
      throw new Error(`Contract ${name} requires an exact recording extension`);
    }
  });
}
