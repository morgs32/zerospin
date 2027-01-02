import { mapValues, pick } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import type { IAnyAggregateActorRelease } from '../../../aggregateActor/types.ts';
import {
  isAggregateContract,
  isServiceContract,
} from '../../../contracts/make/constructContractRelease.ts';
import {
  declaredExecutionContracts,
  executionContracts,
} from '../../../declaration/executionContracts.ts';
import {
  validateActorContracts,
  validateContractExternalOperations,
  validateContractModels,
} from '../../../declaration/validateActorContracts.ts';
import { validateActorModels } from '../../../declaration/validateActorModels.ts';
import { validateReleaseContractGrants } from '../../../declaration/validateReleaseContractGrants.ts';
import { assertValidModels } from '../../../models/assertValidModels.ts';
import { isLimitedModel } from '../../../models/make/makeLimitedModel.ts';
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
  const releases = new Set<IAnyAggregateRelease | IAnyServiceRelease>();

  const validateActor = (
    actor: IAnyAggregateActorRelease | IAnyServiceActorRelease,
    sources: IModelSources,
    inventory: ReturnType<typeof executionContracts>,
  ): void => {
    const exposedModels = actor.exposedModels ?? {};
    // An Actor can be reused in a release that subscribes to a previously owned model.
    validateActorModels({
      actorName: actor.name,
      exposedModels,
      canonicalModels: actor.db.models,
      ...sources,
    });
    mapValues(exposedModels, (model, name) => {
      if (
        actor.kind === 'aggregate' &&
        actor.subscribable &&
        model !== actor.db.models[name] &&
        !isLimitedModel(model)
      ) {
        throw new Error(
          `Actor ${actor.name} must expose its canonical model ${name} or a limited model`,
        );
      }
      if (!Object.hasOwn(actor.selections, name)) {
        throw new Error(`Actor ${actor.name} requires selection ${name}`);
      }
    });
    mapValues(actor.capturedSelections, selection =>
      assertSelectionQueryModels({ selection, models: actor.db.models }),
    );
    const contracts = {
      ...actor.contracts,
      ...pick(actor.historicalContracts, Object.keys(inventory)),
    };
    validateActorContracts({
      actorName: actor.name,
      exposedModels: actor.db.models,
      contracts,
      selections: actor.selections,
      identityBindings: actor.identityBindings
        ? pick(actor.identityBindings, Object.keys(contracts))
        : undefined,
    });
    mapValues(actor.guards, (_guard, commandName) => {
      if (
        !Object.hasOwn(actor.contracts, commandName) &&
        !Object.hasOwn(actor.historicalContracts, commandName)
      ) {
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
    validateReleaseContractGrants(release, contracts);
    assertValidModels({ models, ...sources, context });
    validateContractExternalOperations({
      contracts: declaredExecutionContracts(release),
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
      validateActor(actor, sources, contracts);
      const query = actor.capturedIdentities;
      if (
        query &&
        [query.model.modelName, ...query.joinedModels].some(
          name => release.models[name] !== query.models[name],
        )
      ) {
        throw new Error(
          `Actor ${actorName} identities must use models owned by ${context}`,
        );
      }
      const ownedModels = actor.ownedModels ?? {};
      mapValues(ownedModels, (_, modelName) => {
        if (Object.hasOwn(models, modelName)) {
          throw new Error(
            `Actor ${actorName} owned model ${modelName} conflicts with a release model`,
          );
        }
      });
      const actorModels = { ...models, ...ownedModels };
      assertValidModels({
        models: actorModels,
        ...sources,
        context: `${context} Actor ${actorName}`,
      });
      mapValues(actor.db.models, (model, modelName) => {
        if (actorModels[modelName] !== model) {
          throw new Error(
            `Actor ${actorName} database model ${modelName} must reference ${release.name}@${release.version}`,
          );
        }
      });
      mapValues(actor.capturedSelections, (selection, modelName) => {
        for (const name of selection.joinedModels) {
          if (
            !Object.hasOwn(release.models, name) &&
            !Object.hasOwn(ownedModels, name)
          ) {
            throw new Error(
              `Actor ${actorName}.${modelName} cannot join subscribed model ${name}`,
            );
          }
        }
        if (actorModels[modelName] !== selection.model) {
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
