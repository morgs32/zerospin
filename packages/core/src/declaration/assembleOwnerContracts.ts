import { mapValues } from 'es-toolkit';

import type { IContinuationRelease } from '../contracts/continuation.ts';
import {
  isAggregateContract,
  isContract,
} from '../contracts/make/constructContractRelease.ts';
import type { IOperationDefinitions } from '../contracts/operationDefinition.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';

export type IActorGrants<
  ACTORS extends Readonly<
    Record<
      string,
      {
        readonly contracts: IAnyContracts;
        readonly deprecated: { readonly contracts: IAnyContracts };
      }
    >
  >,
> =
  | ACTORS[keyof ACTORS]['contracts']
  | ACTORS[keyof ACTORS]['deprecated']['contracts'];

export type IExplicitContracts<CONTRACTS> = {
  [K in keyof CONTRACTS]: CONTRACTS[K] extends { readonly continues: unknown }
    ? never
    : CONTRACTS[K];
};

/** Collect non-private implementations before generating selection commands. */
export function assembleOwnerContracts(props: {
  actors: Readonly<
    Record<
      string,
      {
        readonly contracts: IAnyContracts;
        deprecated: { contracts: IAnyContracts };
      }
    >
  >;
  declaredContracts?: IAnyContracts;
  external: IAnyContracts;
}): IAnyContracts {
  const { actors, declaredContracts = {}, external } = props;
  const contracts: Record<string, IContractRelease> = Object.assign(
    Object.create(null),
    external,
  );
  mapValues(external, contract => {
    if (contract.continues !== undefined) {
      throw new Error('A continuation cannot have an external grant');
    }
  });
  mapValues(actors, actor =>
    Object.assign(contracts, actor.contracts, actor.deprecated.contracts),
  );
  mapValues(declaredContracts, contract => {
    if (contract.continues !== undefined) {
      throw new Error(
        'A continuation cannot have an explicit invocation grant',
      );
    }
  });
  return Object.assign(contracts, declaredContracts);
}

export type IExecutionDeclarations = {
  readonly branchFrom?: IExecutionPredecessor | undefined;
  readonly rebuildFrom?: IExecutionPredecessor | undefined;
  readonly contracts: IAnyContracts;
  readonly external: IAnyContracts;
  readonly extensions: Readonly<
    Record<
      string,
      { source: IContractRelease; operations: IOperationDefinitions }
    >
  >;
};

type IExecutionPredecessor = IExecutionDeclarations & {
  readonly version: number;
};

/** Resolve the original authored declaration from a release's own lineage. */
export function findExecutionPredecessor(
  release: IExecutionDeclarations,
  version: number,
) {
  let predecessor = release.branchFrom ?? release.rebuildFrom;
  while (predecessor !== undefined && predecessor.version > version) {
    predecessor = predecessor.branchFrom ?? predecessor.rebuildFrom;
  }
  return predecessor?.version === version ? predecessor : undefined;
}

/** Add private implementations to the execution inventory from the emitting declarations. */
export function executionContracts(
  release: IExecutionDeclarations,
): IAnyContracts {
  const { contracts, external, extensions } = release;
  const inventory: Record<string, IContractRelease> = Object.assign(
    Object.create(null),
    contracts,
  );
  const previous = release.branchFrom ?? release.rebuildFrom;
  if (previous) {
    // Only the private program survives withdrawal. Issuance below always uses
    // the operation declared on the actual emitting release.
    mapValues(executionContracts(previous), (contract, name) => {
      if (!contract.continues) return;
      if (Object.hasOwn(inventory, name)) {
        throw new Error('A continuation cannot have another invocation grant');
      }
      inventory[name] = contract;
    });
  }
  const bound = new Set<string>();
  const register = (
    continuation: IContinuationRelease | undefined,
    source: unknown,
    parent: IContractRelease,
  ) => {
    if (continuation === undefined) return;
    if (
      !isContract(continuation) ||
      isAggregateContract(continuation) !== isAggregateContract(parent) ||
      continuation.continues !== source ||
      continuation.continuationCodec === undefined
    ) {
      throw new Error(
        'A continuation must bind its exact operation in the emitting family',
      );
    }
    const { commandName } = continuation;
    const existing = inventory[commandName];
    if (existing !== undefined && existing !== continuation) {
      throw new Error(
        'A continuation cannot have another invocation grant or a conflicting implementation',
      );
    }
    if (bound.has(commandName)) {
      throw new Error(
        `A duplicate continuation binding for ${commandName} is forbidden`,
      );
    }
    bound.add(commandName);
    inventory[commandName] = continuation;
  };
  for (const declaration of [
    ...Object.values(contracts),
    ...Object.values(extensions),
  ]) {
    const parent = 'source' in declaration ? declaration.source : declaration;
    for (const operation of Object.values(declaration.operations)) {
      if (operation.operationName === 'command') {
        register(operation.continuation, operation.contract, parent);
      }
    }
  }
  mapValues(external, contract => {
    register(
      contract.external?.continuation,
      contract.external?.definition,
      contract,
    );
  });
  return inventory;
}
