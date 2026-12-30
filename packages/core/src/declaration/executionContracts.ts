import { mapValues } from 'es-toolkit';

import type { IContinuationRelease } from '../contracts/continuation.ts';
import {
  isAggregateContract,
  isContract,
  isOrdinaryContract,
} from '../contracts/make/constructContractRelease.ts';
import type { IOperationDefinitions } from '../contracts/operationDefinition.ts';
import type { CommandOperationDeclarationSchema } from '../contracts/RecordedCommandSchema.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';
import { isSelectionCommand } from '../models/selectionInput.ts';

import {
  isTrustedCommandName,
  type IReservedTrustedCommandName,
} from './trustedCommandName.ts';

type IAgentOnly = { readonly agentResource: unknown };
type INonExplicitContract =
  | { readonly continues: unknown }
  | { readonly external: unknown };

export type ITrustedContracts<CONTRACTS> = {
  [K in keyof CONTRACTS as CONTRACTS[K] extends IAgentOnly
    ? never
    : K]: CONTRACTS[K];
};

export type IScheduledContracts<CONTRACTS> = {
  [K in keyof CONTRACTS as CONTRACTS[K] extends IAgentOnly
    ? K
    : never]: CONTRACTS[K];
};

export type IExplicitContracts<CONTRACTS> = {
  [K in keyof CONTRACTS]: CONTRACTS[K] extends INonExplicitContract
    ? never
    : CONTRACTS[K] extends IAgentOnly | null
      ? CONTRACTS[K]
      : K extends IReservedTrustedCommandName
        ? never
        : CONTRACTS[K];
};

export type ITrustedContractPatch<CONTRACTS> = {
  [K in keyof CONTRACTS]: Extract<
    CONTRACTS[K],
    IAgentOnly | INonExplicitContract
  > extends never
    ? CONTRACTS[K]
    : never;
};

export type IScheduledContractPatch<CONTRACTS> = {
  [K in keyof CONTRACTS]: CONTRACTS[K] extends IAgentOnly | null
    ? CONTRACTS[K]
    : never;
};

/** Creation classifies a single input. Upgrades provide separate patched maps. */
export function resolveDeclaredContracts(
  declarations: IAnyContracts,
  scheduledDeclarations?: IAnyContracts,
) {
  const initialRelease = scheduledDeclarations === undefined;
  const contracts: Record<string, IContractRelease> = Object.create(null);
  const scheduled: Record<string, IContractRelease> = Object.create(null);
  mapValues(declarations, (contract, name) => {
    if (contract.continues !== undefined) {
      throw new Error(
        'A continuation cannot have an explicit invocation grant',
      );
    }
    if (contract.external !== undefined) {
      throw new Error('External implementations must be declared in external');
    }
    if (contract.agentResource === undefined) {
      if (!isTrustedCommandName(name)) {
        throw new Error(`Reserved trusted command name ${name}`);
      }
      contracts[name] = contract;
    } else if (initialRelease) {
      scheduled[name] = contract;
    } else {
      throw new Error(
        'Agent-only implementations must be patched in scheduled',
      );
    }
  });
  mapValues(scheduledDeclarations ?? {}, (contract, name) => {
    if (
      contract.agentResource === undefined ||
      contract.external !== undefined ||
      contract.continues !== undefined
    ) {
      throw new Error('Scheduled registrations require an Agent-only contract');
    }
    if (Object.hasOwn(contracts, name)) {
      throw new Error(
        `Contract "${name}" cannot be both trusted and scheduled`,
      );
    }
    scheduled[name] = contract;
  });
  return {
    contracts: Object.freeze(contracts),
    scheduled: Object.freeze(scheduled),
  };
}

export type IExecutionDeclarations = {
  readonly branchFrom?: IExecutionPredecessor | undefined;
  readonly rebuildFrom?: IExecutionPredecessor | undefined;
  readonly contracts: IAnyContracts;
  readonly scheduled: IAnyContracts;
  readonly selectionContracts: IAnyContracts;
  readonly actors: Readonly<
    Record<
      string,
      {
        readonly contracts: IAnyContracts;
        readonly deprecated: { readonly contracts: IAnyContracts };
      }
    >
  >;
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

/** Collect implementations declared by this release and its Actors. */
function declaredExecutionContracts(
  release: IExecutionDeclarations,
): IAnyContracts {
  const { actors, contracts, scheduled, selectionContracts, external } =
    release;
  const current: Record<string, IContractRelease> = Object.assign(
    Object.create(null),
    external,
  );
  mapValues(external, contract => {
    if (contract.continues !== undefined) {
      throw new Error('A continuation cannot have an external grant');
    }
  });
  mapValues(actors, actor =>
    Object.assign(current, actor.contracts, actor.deprecated.contracts),
  );
  return Object.assign(current, scheduled, contracts, selectionContracts);
}

/** Resolve operations from an emitting release's current declarations. */
export function getCommandOperationDeclarations(
  release: IExecutionDeclarations,
  declaration: typeof CommandOperationDeclarationSchema.Type,
): IOperationDefinitions | undefined {
  const registry = declaration.extension
    ? release.extensions
    : declaredExecutionContracts(release);
  return Object.hasOwn(registry, declaration.commandName)
    ? registry[declaration.commandName]?.operations
    : undefined;
}

/** Derive the release's complete execution inventory, including retained programs. */
export function executionContracts(
  release: IExecutionDeclarations,
): IAnyContracts {
  const current = declaredExecutionContracts(release);
  const inventory: Record<string, IContractRelease> = Object.assign(
    Object.create(null),
    current,
  );
  const previous = release.branchFrom ?? release.rebuildFrom;
  if (previous) {
    mapValues(executionContracts(previous), (contract, name) => {
      if (contract.continues !== undefined) {
        if (Object.hasOwn(inventory, name)) {
          throw new Error(
            'A continuation cannot have another invocation grant',
          );
        }
        inventory[name] = contract;
      } else if (
        isOrdinaryContract(contract) &&
        !isSelectionCommand(name) &&
        !Object.hasOwn(previous.contracts, name) &&
        !Object.hasOwn(inventory, name)
      ) {
        // Removing an Actor grant does not remove the release implementation.
        inventory[name] = contract;
      }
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
    ...Object.values(current),
    ...Object.values(release.extensions),
  ]) {
    const parent = 'source' in declaration ? declaration.source : declaration;
    for (const operation of Object.values(declaration.operations)) {
      if (operation.operationName === 'command') {
        register(operation.continuation, operation.contract, parent);
      }
    }
  }
  mapValues(release.external, contract => {
    register(
      contract.external?.continuation,
      contract.external?.definition,
      contract,
    );
  });
  return inventory;
}
