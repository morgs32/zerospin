import { mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import type { IAnyAggregateActorRelease } from '../../../aggregateActor/types.ts';
import {
  isAggregateContract,
  isServiceContract,
} from '../../../contracts/make/constructContractRelease.ts';
import type { IAnyContracts } from '../../../contracts/types.ts';
import { executionContracts } from '../../../declaration/assembleOwnerContracts.ts';
import {
  validateActorContracts,
  validateContractExternalOperations,
  validateContractModels,
} from '../../../declaration/validateActorContracts.ts';
import { validateActorModels } from '../../../declaration/validateActorModels.ts';
import { assertValidModels } from '../../../models/assertValidModels.ts';
import { assertSelectionQueryModels } from '../../../models/makeSelection.ts';
import {
  resolveModels,
  type IModelSources,
} from '../../../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { IAnyServiceActorRelease } from '../../../serviceActor/types.ts';
import type { ISystem } from '../../types.ts';

/** Check native declaration relationships once after the complete System is assembled. */
export function validateDeclarationMetadata(system: ISystem): void {
  const actors = new Set<IAnyAggregateActorRelease | IAnyServiceActorRelease>();
  const releases = new Set<IAnyAggregateRelease | IAnyServiceRelease>();

  const validateActor = (
    actor: IAnyAggregateActorRelease | IAnyServiceActorRelease,
    sources: IModelSources,
  ): void => {
    const exposedModels = actor.exposedModels ?? {};
    // An Actor can be reused in a release that subscribes to a previously owned model.
    validateActorModels({
      actorName: actor.name,
      exposedModels,
      canonicalModels: actor.db.models,
      ...sources,
    });
    if (actors.has(actor)) return;
    actors.add(actor);
    mapValues(exposedModels, (model, name) => {
      if (
        actor.kind === 'aggregate' &&
        actor.subscribable &&
        model !== actor.db.models[name]
      ) {
        throw new Error(
          `Actor ${actor.name} must expose the exact Aggregate model ${name}`,
        );
      }
      if (!Object.hasOwn(actor.selections, name)) {
        throw new Error(`Actor ${actor.name} requires selection ${name}`);
      }
    });
    mapValues(actor.capturedSelections, selection =>
      assertSelectionQueryModels({ selection, models: actor.db.models }),
    );
    const contracts = { ...actor.contracts, ...actor.deprecated.contracts };
    validateActorContracts({
      actorName: actor.name,
      exposedModels: actor.db.models,
      contracts,
      selections: actor.selections,
      identityBindings: actor.identityBindings,
    });
    mapValues(actor.guards, (_guard, commandName) => {
      if (!Object.hasOwn(contracts, commandName)) {
        throw new Error(
          `Unknown ${actor.kind} actor guard command ${actor.name}.${commandName}`,
        );
      }
    });
  };

  const validateRelease = (
    release: IAnyAggregateRelease | IAnyServiceRelease,
    context: string,
  ): void => {
    if (releases.has(release)) return;
    releases.add(release);
    const contracts = executionContracts(release);
    const { models, ...sources } = resolveModels(release);
    const validateGrants = (
      grants: IAnyContracts,
      grantContext: string,
      external: boolean,
    ): void => {
      mapValues(grants, (contract, name) => {
        if (name !== contract.commandName) {
          throw new Error(
            `Contract key ${name} must match ${contract.commandName}`,
          );
        }
        if (
          contract.continues !== undefined ||
          contract.agentResource !== undefined ||
          (contract.external !== undefined) !== external
        ) {
          throw new Error(
            `${grantContext} contract ${name} must be ${external ? 'external' : 'ordinary'}`,
          );
        }
        if (contracts[name] !== contract) {
          throw new Error(`Conflicting canonical contract ${name}`);
        }
      });
    };
    validateGrants(release.external, 'External grant', true);
    mapValues(release.actors, (actor, name) =>
      validateGrants(
        { ...actor.contracts, ...actor.deprecated.contracts },
        `Actor ${name}`,
        false,
      ),
    );
    assertValidModels({ models, ...sources, context });
    validateContractExternalOperations({
      contracts,
      context,
      external: release.external,
      extensions: release.extensions,
    });
    mapValues(contracts, (contract, contractName) => {
      if (contractName !== contract.commandName) {
        throw new Error(
          `Contract key ${contractName} must match ${contract.commandName}`,
        );
      }
      validateContractModels({ entry: contract, models, context });
    });
    mapValues(release.actors, (actor, actorName) => {
      if (actorName !== actor.name) {
        throw new Error(`Actor key ${actorName} must match ${actor.name}`);
      }
      validateActor(actor, sources);
      mapValues(actor.db.models, (model, modelName) => {
        if (models[modelName] !== model) {
          throw new Error(
            `Actor ${actorName} database model ${modelName} must reference ${release.name}@${release.version}`,
          );
        }
      });
      mapValues(actor.capturedSelections, (selection, modelName) => {
        for (const name of selection.joinedModels) {
          if (!Object.hasOwn(release.models, name)) {
            throw new Error(
              `Actor ${actorName}.${modelName} cannot join subscribed model ${name}`,
            );
          }
        }
        if (models[modelName] !== selection.model) {
          throw new Error(
            `Actor ${actorName}.${modelName} must reference ${release.name}@${release.version}`,
          );
        }
      });
    });
  };

  mapValues(system.aggregates, registry =>
    mapValues(registry.releases, release => {
      mapValues(release.contracts, contract => {
        if (!isAggregateContract(contract)) {
          throw new Error('Expected a canonical aggregate contract');
        }
      });
      validateRelease(release, `Aggregate ${release.name}@${release.version}`);
    }),
  );
  mapValues(system.services, registry =>
    mapValues(registry.releases, release => {
      mapValues(release.contracts, contract => {
        if (!isServiceContract(contract)) {
          throw new Error('Expected a canonical service contract');
        }
      });
      validateRelease(release, `Service ${release.name}@${release.version}`);
    }),
  );
}
