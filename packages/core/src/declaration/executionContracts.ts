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

type IOrdinaryContract = IContractRelease & {
  readonly agentResource?: never;
  readonly continues?: never;
  readonly external?: never;
};

export type IOrdinaryExecution = {
  readonly contracts: IOrdinaryContract;
  readonly endedSupport: string;
};

type IActorContracts<ACTOR, KEY extends 'contracts' | 'historicalContracts'> =
  ACTOR extends Record<KEY, IAnyContracts>
    ? ACTOR[KEY][keyof ACTOR[KEY]]
    : never;

type IScheduleContracts<ACTOR> = ACTOR extends {
  readonly scheduledContracts?: infer C extends IAnyContracts;
}
  ? C[keyof C]
  : never;

type IContractNames<CONTRACT> = CONTRACT extends IContractRelease
  ? CONTRACT['commandName']
  : never;

type IWithoutContracts<CONTRACT, NAME extends string> = Exclude<
  CONTRACT,
  { readonly commandName: NAME }
>;

type IPreviousInventory<RELEASE> = RELEASE extends {
  readonly __ordinaryExecution?: infer INVENTORY extends IOrdinaryExecution;
}
  ? INVENTORY
  : never;

// Use the exact lineage's version keys as the type-level counterpart to
// includesContractVersion. Runtime still checks canonical object identity.
type IIsContractAncestor<
  CONTRACT extends IContractRelease,
  DESCENDANT,
> = DESCENDANT extends IContractRelease
  ? CONTRACT extends {
      readonly commandName: DESCENDANT['commandName'];
      readonly version: Exclude<
        keyof NonNullable<DESCENDANT['__payloads']>,
        DESCENDANT['version']
      >;
    }
    ? true
    : never
  : never;

type ILatestContracts<
  CANDIDATE,
  CANDIDATES = CANDIDATE,
> = CANDIDATE extends IContractRelease
  ? [IIsContractAncestor<CANDIDATE, CANDIDATES>] extends [never]
    ? CANDIDATE
    : never
  : never;

// Current grants win. Actor history can supply an absent implementation or
// advance the retained implementation along its lineage. A name retired on an
// earlier release cannot return from Actor history after its implementation is gone.
type IRetainedOrdinaryContracts<
  CURRENT,
  HISTORY,
  PREVIOUS,
  ENDED extends string,
> = ILatestContracts<
  IWithoutContracts<
    | PREVIOUS
    | IWithoutContracts<HISTORY, Exclude<ENDED, IContractNames<PREVIOUS>>>,
    IContractNames<CURRENT>
  >
>;

export type IOrdinaryExecutionInventory<
  CONTRACTS extends IAnyContracts,
  ACTORS,
  END_SUPPORT extends string = never,
  PREDECESSOR = never,
  ENDED extends string = string extends END_SUPPORT ? never : END_SUPPORT,
  ENDED_SUPPORT extends string =
    | ENDED
    | IPreviousInventory<PREDECESSOR>['endedSupport'],
  CURRENT = Extract<
    | CONTRACTS[keyof CONTRACTS]
    | IActorContracts<ACTORS[keyof ACTORS], 'contracts'>
    | IScheduleContracts<ACTORS[keyof ACTORS]>,
    IOrdinaryContract
  >,
  HISTORY = Extract<
    IActorContracts<ACTORS[keyof ACTORS], 'historicalContracts'>,
    IOrdinaryContract
  >,
  PREVIOUS = IWithoutContracts<
    IPreviousInventory<PREDECESSOR>['contracts'],
    ENDED
  >,
> = {
  readonly contracts:
    | CURRENT
    | IRetainedOrdinaryContracts<CURRENT, HISTORY, PREVIOUS, ENDED_SUPPORT>;
  readonly endedSupport: ENDED_SUPPORT;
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
  readonly scheduledContracts?: IAnyContracts;
  readonly endSupport: readonly string[];
  readonly deprecatedContracts: readonly string[];
  readonly actors: Readonly<
    Record<
      string,
      {
        readonly contracts: IAnyContracts;
        readonly historicalContracts: IAnyContracts;
        readonly scheduledContracts?: IAnyContracts;
        readonly session?:
          | {
              readonly initialize?: { readonly command: IContractRelease };
            }
          | undefined;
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
export function declaredExecutionContracts(
  release: IExecutionDeclarations,
): IAnyContracts {
  const { actors, contracts, scheduled, external } = release;
  const current: Record<string, IContractRelease> = Object.assign(
    Object.create(null),
    external,
  );
  mapValues(external, contract => {
    if (contract.continues !== undefined) {
      throw new Error('A continuation cannot have an external grant');
    }
  });
  mapValues(actors, actor => {
    Object.assign(current, actor.scheduledContracts, actor.contracts);
    const command = actor.session?.initialize?.command;
    if (command) current[command.commandName] = command;
  });
  return Object.assign(
    current,
    scheduled,
    release.scheduledContracts,
    contracts,
  );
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

export function includesContractVersion(
  canonical: IContractRelease,
  contract: IContractRelease,
): boolean {
  for (
    let version: IContractRelease | undefined = canonical;
    version !== undefined;
    version = version.previous
  ) {
    if (version === contract) return true;
  }
  return false;
}

function supportsRetirement(contract: IContractRelease): boolean {
  return isOrdinaryContract(contract) || contract.continues !== undefined;
}

function endedSupport(release: IExecutionDeclarations, name: string): boolean {
  for (
    let version: IExecutionDeclarations | undefined = release;
    version !== undefined;
    version = version.branchFrom ?? version.rebuildFrom
  ) {
    if (version.endSupport.includes(name)) return true;
  }
  return false;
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
  const previousInventory = previous ? executionContracts(previous) : {};
  const ended = new Set(release.endSupport);
  const deprecated = new Set(release.deprecatedContracts);
  if (
    ended.size !== release.endSupport.length ||
    deprecated.size !== release.deprecatedContracts.length
  ) {
    throw new Error(
      'Contract support declarations must name each contract once',
    );
  }
  for (const name of ended) {
    const contract = previousInventory[name];
    if (!contract || !supportsRetirement(contract)) {
      throw new Error(`Cannot end support for unknown replay contract ${name}`);
    }
    if (Object.hasOwn(current, name)) {
      throw new Error(`Cannot end support for a declared contract ${name}`);
    }
  }
  mapValues(previousInventory, (contract, name) => {
    if (ended.has(name) || !supportsRetirement(contract)) return;
    const declared = current[name];
    if (declared !== undefined) {
      if (contract.continues !== undefined) {
        throw new Error('A continuation cannot have another invocation grant');
      }
      if (!isOrdinaryContract(declared)) {
        throw new Error(
          `Cannot replace replay contract ${name} with a different execution kind`,
        );
      }
    }
    inventory[name] ??= contract;
  });
  mapValues(release.actors, actor =>
    mapValues(actor.historicalContracts, (contract, name) => {
      const canonical = inventory[name];
      if (canonical === undefined && endedSupport(release, name)) return;
      if (
        canonical === undefined ||
        (!Object.hasOwn(current, name) &&
          includesContractVersion(contract, canonical))
      ) {
        inventory[name] = contract;
      }
    }),
  );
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
    if (ended.has(commandName)) {
      throw new Error(
        `Cannot end support for a declared contract ${commandName}`,
      );
    }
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
  for (const name of deprecated) {
    const contract = inventory[name];
    if (!contract || !supportsRetirement(contract)) {
      throw new Error(`Cannot deprecate unsupported replay contract ${name}`);
    }
  }
  return inventory;
}

/** Release metadata also references Actor contracts after executable support ends. */
export function releaseContractDefinitions(release: IExecutionDeclarations) {
  const contracts = new Set(Object.values(executionContracts(release)));
  for (const actor of Object.values(release.actors)) {
    for (const contract of Object.values(actor.historicalContracts)) {
      contracts.add(contract);
    }
  }
  return contracts;
}
