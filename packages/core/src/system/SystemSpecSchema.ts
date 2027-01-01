import { PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { isSubscriptionActor } from '../actor/isSubscriptionActor.ts';
import { AgentReleaseSpecSchema } from '../agent/AgentReleaseSpecSchema.ts';
import { AggregateSpecSchema } from '../aggregate/AggregateSpecSchema.ts';
import {
  checkContractLineage,
  ContractSpecSchema,
} from '../contracts/ContractSpecSchema.ts';
import { normalizeReadField } from '../contracts/readProjection.ts';
import {
  AuthoredNameSchema,
  checkDistinctAuthoredNames,
  makeAuthoredNameRegistry,
} from '../declaration/AuthoredNameSchema.ts';
import { checkSubscriptionGrants } from '../declaration/checkSubscriptionGrants.ts';
import { matchesContinuationInput } from '../declaration/matchesContinuationInput.ts';
import { matchesOperationPayload } from '../declaration/matchesOperationPayload.ts';
import {
  ActorSpecSchema,
  checkActorSpec,
  checkHistoricalActorGrants,
  checkReleaseContractStatus,
  checkReleaseOperations,
  checkTrustedContractGrants,
  getFreshOperationContractNames,
  hasVersionedSupport,
} from '../declaration/ReleaseSpecSchemas.ts';
import { sameBranchSubscriptions } from '../declaration/subscriptionSpecs.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { ModelSpecSchema } from '../models/ModelSpecSchema.ts';
import { isPrivateSubscriptionCommandName } from '../models/selectionInput.ts';
import { ServiceSpecSchema } from '../service/ServiceSpecSchema.ts';

import { checkScheduleDispatcher } from './checkScheduleDispatcher.ts';

const modelVersions = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, ModelSpecSchema),
);
const contractVersions = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, ContractSpecSchema).check(
    Schema.makeFilter(checkContractLineage),
  ),
);
const agentVersions = makeAuthoredNameRegistry(
  Schema.Record(Schema.String, AgentReleaseSpecSchema),
);
const aggregateOwner = Schema.Struct({
  releases: Schema.Record(Schema.String, AggregateSpecSchema).check(
    Schema.isMinProperties(1),
  ),
  modelVersions,
  contractVersions,
  actorVersions: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, ActorSpecSchema),
  ),
  scheduleDispatcher: Schema.optionalKey(VersionSchema),
  agentVersions,
});
const serviceOwner = Schema.Struct({
  releases: Schema.Record(Schema.String, ServiceSpecSchema),
  modelVersions,
  contractVersions,
  actorVersions: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, ActorSpecSchema),
  ),
  scheduleDispatcher: Schema.optionalKey(VersionSchema),
  agentVersions,
});
const systemSpecFields = {
  systemName: AuthoredNameSchema,
  aggregates: makeAuthoredNameRegistry(aggregateOwner),
  services: makeAuthoredNameRegistry(serviceOwner),
  aggregateAgents: makeAuthoredNameRegistry(
    makeAuthoredNameRegistry(
      Schema.Struct({
        aggregateVersion: VersionSchema,
        agentVersion: VersionSchema,
      }),
    ),
  ),
  serviceAgents: makeAuthoredNameRegistry(
    makeAuthoredNameRegistry(
      Schema.Struct({
        serviceVersion: VersionSchema,
        agentVersion: VersionSchema,
      }),
    ),
  ),
};
const bodySchema = Schema.Struct(systemSpecFields);

type IOwner = typeof aggregateOwner.Type | typeof serviceOwner.Type;
type IRelease = typeof AggregateSpecSchema.Type | typeof ServiceSpecSchema.Type;
type IContract = typeof ContractSpecSchema.Type;
type IActor = typeof ActorSpecSchema.Type;

function validateOwner(
  owner: IOwner,
  ownerName: string,
  spec: typeof bodySchema.Type,
) {
  let failure: string | undefined;
  const reject = (message: string) => {
    failure ??= message;
  };
  mapValues(owner.modelVersions, (versions, modelName) =>
    mapValues(versions, (model, version) => {
      if (model.modelName !== modelName || String(model.version) !== version) {
        reject(
          `Model ${ownerName}.${modelName}@${version} identity must match its registry`,
        );
      }
    }),
  );
  const requireModel = (
    modelName: string,
    version: number,
    context: string,
  ) => {
    const model = owner.modelVersions[modelName]?.[version];
    if (model === undefined) {
      reject(`${context} refers to missing model ${modelName}@${version}`);
    }
    return model;
  };
  for (const commandName of Object.keys(owner.contractVersions)) {
    if (isPrivateSubscriptionCommandName(commandName)) {
      reject(`Subscription reserves command ${commandName}`);
    }
  }
  mapValues(owner.contractVersions, (versions, commandName) =>
    mapValues(versions, (contract, version) => {
      if (
        contract.commandName !== commandName ||
        String(contract.version) !== version
      ) {
        reject(
          `Contract ${ownerName}.${commandName}@${version} identity must match its registry`,
        );
      }
      const projectedModels = new Set(Object.keys(contract.models));
      mapValues(contract.models, (projection, modelName) => {
        const id = projection.fields.id;
        if (
          id === undefined ||
          id.kind !== PrimitiveKind.Id ||
          !id.primaryKey ||
          id.abbreviation !== projection.abbreviation
        ) {
          reject(
            `Contract ${ownerName}.${commandName}@${version} has an invalid read identity for ${modelName}`,
          );
        }
        if (
          !Object.values(owner.modelVersions[modelName] ?? {}).some(
            model => model.abbreviation === projection.abbreviation,
          )
        ) {
          reject(
            `Contract ${ownerName}.${commandName}@${version} has an unknown read model ${modelName}`,
          );
        }
        mapValues(projection.fields, (field, fieldName) => {
          if (!isEqual(field, normalizeReadField(field, projectedModels))) {
            reject(
              `Contract ${ownerName}.${commandName}@${version} has a non-normalized read field ${modelName}.${fieldName}`,
            );
          }
        });
      });
      for (const operation of contract.operations) {
        if ('model' in operation) {
          requireModel(
            operation.model.modelName,
            operation.model.version,
            `Contract ${ownerName}.${commandName}@${version} operation`,
          );
        }
      }
    }),
  );
  const validateContractReferences = (
    bindings: Readonly<Record<string, number>>,
    context: string,
  ) => {
    mapValues(bindings, (contractVersion, commandName) => {
      if (
        owner.contractVersions[commandName]?.[contractVersion] === undefined
      ) {
        reject(
          `${context} refers to missing contract ${commandName}@${contractVersion}`,
        );
      }
    });
  };
  mapValues(owner.actorVersions, (versions, actorName) =>
    mapValues(versions, (actor, version) => {
      if (actor.name !== actorName || String(actor.version) !== version) {
        reject(
          `Actor ${ownerName}.${actorName}@${version} identity must match its registry`,
        );
      }
      const checked = checkActorSpec(
        actor,
        owner.contractVersions,
        owner.modelVersions,
        Object.hasOwn(spec.aggregates, ownerName) ? ['aggregateId'] : [],
      );
      if (checked !== true) reject(checked);
      if (actor.authorize) {
        mapValues(
          actor.authorize.aggregateApis,
          ({ aggregateName, aggregateVersion }, alias) => {
            const provider = Object.hasOwn(spec.aggregates, aggregateName)
              ? spec.aggregates[aggregateName]?.releases[aggregateVersion]
              : undefined;
            if (!provider?.apiMethods?.length) {
              reject(
                `${ownerName}.${actorName}.authorize.${alias} requires the API of ${aggregateName}@${aggregateVersion}`,
              );
            }
          },
        );
      }
      validateContractReferences(
        actor.contracts,
        `Actor ${ownerName}.${actorName}@${version}`,
      );
    }),
  );
  mapValues(owner.agentVersions, (versions, agentName) =>
    mapValues(versions, (agent, version) => {
      if (agent.name !== agentName || String(agent.agentVersion) !== version) {
        reject(
          `Agent ${ownerName}.${agentName}@${version} identity must match its registry`,
        );
      }
      const release = owner.releases[agent.ownerReleaseVersion];
      if (!release) {
        reject(
          `Agent ${ownerName}.${agentName} requires its exact owner release`,
        );
        return;
      }
      mapValues(agent.commandSchedules, (schedule, commandName) => {
        const { contractVersion, modelName, modelVersion, fields } = schedule;
        const contract = owner.contractVersions[commandName]?.[contractVersion];
        const model = owner.modelVersions[modelName]?.[modelVersion];
        if (
          release.contracts[commandName] !== contractVersion ||
          contract?.agentResource?.name !== modelName ||
          release.models[modelName] !== modelVersion ||
          model === undefined ||
          contract.agentResource.abbreviation !== model.abbreviation ||
          new Set(fields).size !== fields.length ||
          fields.some(
            field =>
              field === 'modelName' ||
              field === 'version' ||
              !Object.hasOwn(model.propertiesShape, field),
          )
        ) {
          reject(
            `Agent ${ownerName}.${agentName} schedule ${commandName} must match its owner contract, model and fields`,
          );
        }
      });
    }),
  );
  function validateContractModels(
    contract: Pick<IContract, 'commandName' | 'models' | 'operations'>,
    release: IRelease,
    actor?: IActor,
  ) {
    const projectedModels = new Set(Object.keys(contract.models));
    const requireBoundModel = (modelName: string, version: number) => {
      if (release.models[modelName] !== version) {
        reject(
          `Contract ${ownerName}.${contract.commandName} model must match its release binding`,
        );
      }
      if (actor && actor.models[modelName] !== version) {
        reject('Actor mutation must match its database');
      }
    };
    mapValues(contract.models, (projection, modelName) => {
      const version = release.models[modelName];
      const model =
        version === undefined
          ? undefined
          : owner.modelVersions[modelName]?.[version];

      if (
        model === undefined ||
        model.abbreviation !== projection.abbreviation ||
        (actor !== undefined && actor.models[modelName] !== version)
      ) {
        reject(
          `Contract ${ownerName}.${contract.commandName} read model ${modelName} is unavailable`,
        );
        return;
      }
      mapValues(projection.fields, (expected, field) => {
        const actual = model.propertiesShape[field];

        const normalized = (descriptor: typeof actual) =>
          descriptor === undefined
            ? undefined
            : normalizeReadField(descriptor, projectedModels);
        if (!isEqual(expected, normalized(actual))) {
          reject(
            `Contract ${ownerName}.${contract.commandName} read field ${modelName}.${field} is incompatible`,
          );
        }
      });
    });
    for (const operation of contract.operations) {
      if ('model' in operation) {
        requireBoundModel(operation.model.modelName, operation.model.version);
      }
    }
  }
  const dispatcherError = checkScheduleDispatcher(
    owner.scheduleDispatcher,
    Object.values(owner.releases)
      .filter(
        release =>
          Object.keys(release.scheduledContracts ?? {}).length > 0 ||
          Object.entries<number>(release.actors).some(
            ([name, version]) =>
              Object.keys(
                owner.actorVersions[name]?.[version]?.scheduledContracts ?? {},
              ).length > 0,
          ),
      )
      .map(release => release.version),
  );
  if (dispatcherError) reject(dispatcherError);
  mapValues(owner.releases, (release, version) => {
    for (const grant of release.aggregateApiGrants ?? []) {
      const api =
        spec.aggregates[grant.aggregateName]?.releases[grant.aggregateVersion]
          ?.apiMethods;
      for (const method of grant.methods) {
        if (!api?.includes(method)) {
          reject(
            `${ownerName}@${version} requires undeclared Aggregate API method ${grant.aggregateName}@${grant.aggregateVersion}.${method}`,
          );
        }
      }
    }
    if (release.name !== ownerName || String(release.version) !== version) {
      reject('Owner release identity must match its registry');
    }
    const validateCommandOperation = (
      operation: IContract['commandOperations'][string],
    ) => {
      const destination = (
        operation.family === 'aggregate' ? spec.aggregates : spec.services
      )[operation.destinationName];
      const binding = destination?.releases[operation.destinationVersion];
      const { contractName, contractVersion } = operation;
      const contract =
        destination?.contractVersions[contractName]?.[contractVersion];
      if (isPrivateSubscriptionCommandName(contractName)) {
        reject('Command operations cannot invoke a subscription');
      }
      if (
        contract === undefined ||
        binding?.trustedContracts[contractName] !== contractVersion
      ) {
        reject(
          `Command operation requires the exact trusted destination contract for ${operation.destinationName}@${operation.destinationVersion}.${contractName}@${contractVersion}`,
        );
      } else if (
        !matchesOperationPayload(
          contract.payloadShape,
          operation.payloadJsonSchema,
        )
      ) {
        reject(
          'Command operation payload must match its exact destination contract',
        );
      } else if (operation.continuation) {
        const { commandName, version } = operation.continuation;
        const source =
          owner.contractVersions[commandName]?.[version]?.continues;
        if (
          !source ||
          !matchesContinuationInput(source, contract.resultJsonSchema)
        ) {
          reject(
            'Command continuation input must match the exact destination result',
          );
        }
      }
    };
    const validateGrants = (
      grants: Readonly<Record<string, number>>,
      context: string,
      external: boolean,
      actor?: IActor,
    ) => {
      mapValues(grants, (contractVersion, commandName) => {
        const contract = owner.contractVersions[commandName]?.[contractVersion];
        if (
          release.contracts[commandName] !== contractVersion ||
          contract === undefined
        ) {
          reject(`${context} contract must match its release binding`);
        } else if (
          contract.continues !== undefined ||
          contract.agentResource !== undefined ||
          (contract.external !== undefined) !== external
        ) {
          reject(`${context} contract has incompatible contract metadata`);
        } else if (actor) {
          validateContractModels(contract, release, actor);
        }
      });
    };
    validateGrants(release.external, 'External grant', true);
    validateGrants(release.scheduledContracts ?? {}, 'Owner schedule', false);
    mapValues(release.extensions ?? {}, (extension, commandName) => {
      validateContractModels(
        {
          commandName,
          models: extension.models,
          operations: extension.operations,
        },
        release,
      );
      mapValues(extension.commandOperations, validateCommandOperation);
    });
    mapValues(release.external, (contractVersion, commandName) => {
      const request =
        owner.contractVersions[commandName]?.[contractVersion]?.external;
      if (request !== undefined) {
        mapValues(
          request.serviceApis ?? {},
          ({ serviceName, serviceVersion, methods }) => {
            const service =
              spec.services[serviceName]?.releases[serviceVersion];
            if (
              !methods.length ||
              !methods.every(name => service?.apiMethods?.includes(name))
            ) {
              reject(
                `${ownerName}@${version}.${commandName} requires declared methods of ${serviceName}@${serviceVersion}`,
              );
            }
          },
        );
      }
    });
    const actors: IActor[] = [];
    mapValues(release.actors, (actorVersion, actorName) => {
      const actor = owner.actorVersions[actorName]?.[actorVersion];
      if (actor === undefined) {
        reject(
          `Release ${ownerName}@${version} refers to missing Actor ${actorName}@${actorVersion}`,
        );
        return;
      }
      actors.push(actor);
      const exposedModels = actor.exposedModels ?? {};
      mapValues(exposedModels, (model, modelName) => {
        if (
          (actor.ownedModels?.[modelName]?.version ??
            release.models[modelName]) !== model.version
        ) {
          reject(
            `Actor ${ownerName}.${actorName} model must match its release binding`,
          );
        }
      });
      mapValues(actor.models, (version, name) => {
        if (
          actor.ownedModels?.[name]
            ? Object.hasOwn(release.models, name)
            : release.models[name] !== version
        ) {
          reject('Actor database model must match its release binding');
        }
      });
      const historical = checkHistoricalActorGrants(
        actor,
        release,
        owner.contractVersions,
        owner.modelVersions,
      );
      if (historical !== true) reject(historical);
      mapValues(actor.historicalContracts, (contractVersion, commandName) => {
        const contract = owner.contractVersions[commandName]?.[contractVersion];
        if (contract && Object.hasOwn(release.contracts, commandName)) {
          validateContractModels(contract, release, actor);
        }
      });
      validateGrants(actor.scheduledContracts ?? {}, 'Actor schedule', false);
      validateGrants(actor.contracts, 'Actor grant', false, actor);
      const initializer = actor.session?.initialize;
      if (
        initializer &&
        release.contracts[initializer.commandName] !==
          initializer.contractVersion
      ) {
        reject(
          'Session initializer must match its exact owner release binding',
        );
      }
    });
    const validOperations = checkReleaseOperations(
      release,
      owner.contractVersions,
      actors,
      Object.hasOwn(spec.aggregates, ownerName) ? 'aggregate' : 'service',
    );
    if (validOperations !== true) reject(validOperations);
    const writers = checkSubscriptionGrants(
      release,
      actors,
      owner.contractVersions,
      owner.modelVersions,
    );
    if (typeof writers === 'string') {
      reject(writers);
      return;
    }
    mapValues(release.models, (modelVersion, modelName) => {
      const context = `Release ${ownerName}@${version}`;
      const model = requireModel(modelName, modelVersion, context);
      // The source owns its relations. A selection can omit the referenced table.
      if (model === undefined || writers.has(modelName)) return;
      mapValues(model.propertiesShape, (descriptor, field) => {
        if (!('references' in descriptor) || !descriptor.references) return;
        const { tableName, columnName } = descriptor.references;
        const binding = release.models[tableName];
        const referencedModel =
          binding === undefined
            ? undefined
            : owner.modelVersions[tableName]?.[binding];
        const id = referencedModel?.propertiesShape.id;
        if (
          columnName !== 'id' ||
          id?.kind !== PrimitiveKind.Id ||
          !id.primaryKey ||
          id.abbreviation !== referencedModel?.abbreviation ||
          descriptor.kind !== PrimitiveKind.Id ||
          descriptor.abbreviation !== id.abbreviation
        ) {
          reject(`${context} must bind ${tableName} for ${modelName}.${field}`);
        }
      });
    });
    const fresh = getFreshOperationContractNames(
      release,
      owner.contractVersions,
      actors,
    );
    mapValues(release.contracts, (contractVersion, commandName) => {
      const contract = owner.contractVersions[commandName]?.[contractVersion];
      if (!contract) return;
      validateContractModels(contract, release);
      if (fresh.has(commandName)) {
        mapValues(contract.commandOperations, validateCommandOperation);
      }
    });
    const support = checkReleaseContractStatus(release, owner.contractVersions);
    if (support !== true) reject(support);
    const transition = checkReleaseSupportTransition(owner, release);
    if (transition !== true) reject(transition);
    const checked = checkTrustedContractGrants(release, owner.contractVersions);
    if (checked !== true) reject(checked);
  });
  return failure;
}

/** A later release can end support without changing the predecessor's published status. */
function checkReleaseSupportTransition(owner: IOwner, release: IRelease) {
  const predecessor = release.branchFrom ?? release.rebuildFrom;
  const previous =
    predecessor === undefined ? undefined : owner.releases[predecessor];
  if (previous === undefined) return true;

  const ended = new Set(release.endSupport);
  for (const name of ended) {
    const version = previous.contracts[name];
    if (
      version === undefined ||
      !hasVersionedSupport(name, owner.contractVersions[name]?.[version])
    ) {
      return 'Ending contract support requires a supported predecessor command';
    }
  }

  for (const name of Object.keys(previous.contracts)) {
    const priorVersion = previous.contracts[name];
    if (priorVersion === undefined || ended.has(name)) continue;
    const definitions = owner.contractVersions[name];
    const prior = definitions?.[priorVersion];
    if (!hasVersionedSupport(name, prior)) continue;
    const receivingVersion = release.contracts[name];
    const receiving =
      receivingVersion === undefined
        ? undefined
        : definitions?.[receivingVersion];
    if (
      !Object.hasOwn(release.contracts, name) ||
      !hasVersionedSupport(name, receiving) ||
      (prior?.continues !== undefined) !== (receiving?.continues !== undefined)
    ) {
      return 'Release must explicitly end support for a predecessor command';
    }
  }

  for (const actorName of Object.keys(previous.actors)) {
    const versions = owner.actorVersions[actorName];
    const previousVersion = previous.actors[actorName];
    if (previousVersion === undefined) continue;
    const previousActor = versions?.[previousVersion];
    const nextVersion = release.actors[actorName];
    const next =
      nextVersion === undefined ? undefined : versions?.[nextVersion];
    if (previousActor === undefined) continue;
    const previousGrants = {
      ...previousActor.historicalContracts,
      ...previousActor.contracts,
    };
    for (const name of Object.keys(previousGrants)) {
      if (
        Object.hasOwn(previous.contracts, name) &&
        Object.hasOwn(release.contracts, name) &&
        (next === undefined ||
          (!Object.hasOwn(next.contracts, name) &&
            !Object.hasOwn(next.historicalContracts, name)))
      ) {
        return `Release must retain Actor ${actorName} for supported command ${name}`;
      }
    }
  }
  return true;
}

function matchesSubscription(props: {
  consumer: IRelease;
  owner: IOwner;
  source: NonNullable<IRelease['subscriptions']>[string];
  provider: IOwner | undefined;
  version: number;
}) {
  const { consumer, owner, source, provider, version } = props;
  const { actorName, actorVersion } = source;
  const release = provider?.releases[version];
  const actor = provider?.actorVersions[actorName]?.[actorVersion];
  if (
    release?.actors[actorName] !== actorVersion ||
    !isSubscriptionActor(actor)
  ) {
    return false;
  }
  const grant = source.contracts.startSubscription;
  const exposed = actor.exposedModels;
  return (
    grant &&
    Object.keys(grant.models).length === Object.keys(exposed).length &&
    Object.values(exposed).every(
      model =>
        Object.hasOwn(grant.models, model.modelName) &&
        consumer.models[model.modelName] === model.version &&
        isEqual(owner.modelVersions[model.modelName]?.[model.version], model),
    )
  );
}

function validateReferences(spec: typeof bodySchema.Type) {
  const names = checkDistinctAuthoredNames(spec);
  if (names !== true) return names;
  if (!Schema.is(Schema.Json)(spec)) {
    return 'SystemSpec metadata must contain only JSON values';
  }
  let failure: string | undefined;
  mapValues(spec.aggregates, (owner, ownerName) => {
    failure ??= validateOwner(owner, ownerName, spec);
    const firstVersion = Math.min(
      ...Object.values(owner.releases).map(release => release.version),
    );
    mapValues(owner.releases, release => {
      mapValues(release.subscriptions ?? {}, (source, name) => {
        if (
          !matchesSubscription({
            consumer: release,
            owner,
            source,
            provider: spec.services[source.serviceName],
            version: source.serviceVersion,
          })
        ) {
          failure ??= `Aggregate subscription ${name} must match its exact Service Actor`;
        }
      });
      const predecessor = release.branchFrom ?? release.rebuildFrom;
      if (predecessor === undefined && release.version !== firstVersion) {
        failure ??= `Aggregate ${ownerName}@${release.version} must name a predecessor`;
      }
      if (
        predecessor !== undefined &&
        (predecessor >= release.version ||
          !Object.hasOwn(owner.releases, predecessor))
      ) {
        failure ??= `Aggregate ${ownerName}@${release.version} must name a registered earlier release of the same Aggregate as its predecessor`;
      }
      if (
        release.branchFrom !== undefined &&
        !sameBranchSubscriptions(
          release.subscriptions,
          owner.releases[release.branchFrom]?.subscriptions,
        )
      ) {
        failure ??= `Aggregate ${ownerName}@${release.version} requires rebuildFrom to change subscriptions`;
      }
      if (
        release.branchFrom !== undefined &&
        !isEqual(release.models, owner.releases[release.branchFrom]?.models)
      ) {
        failure ??= `Aggregate ${ownerName}@${release.version} must bind the same model names and versions as its branchFrom predecessor`;
      }
    });
  });
  mapValues(spec.services, (owner, ownerName) => {
    const serviceVersions = Object.values(owner.releases).map(
      release => release.version,
    );
    const firstServiceVersion =
      serviceVersions.length === 0 ? undefined : Math.min(...serviceVersions);
    mapValues(owner.releases, release => {
      const predecessor = release.branchFrom ?? release.rebuildFrom;
      mapValues(release.subscriptions ?? {}, (source, name) => {
        if (
          !matchesSubscription({
            consumer: release,
            owner,
            source,
            provider: spec.aggregates[source.aggregateName],
            version: source.aggregateVersion,
          })
        ) {
          failure ??= `Service subscription ${name} must match its exact Aggregate Actor`;
        }
      });
      if (
        predecessor === undefined &&
        release.version !== firstServiceVersion
      ) {
        failure ??= `Service ${ownerName}@${release.version} must name a predecessor`;
      }
      if (
        predecessor !== undefined &&
        (predecessor >= release.version ||
          !Object.hasOwn(owner.releases, predecessor))
      ) {
        failure ??= `Service ${ownerName}@${release.version} must name a registered earlier release of the same Service as its predecessor`;
      }
      if (
        release.branchFrom !== undefined &&
        !sameBranchSubscriptions(
          release.subscriptions,
          owner.releases[release.branchFrom]?.subscriptions,
        )
      ) {
        failure ??= `Service ${ownerName}@${release.version} requires rebuildFrom to change subscriptions`;
      }
      if (
        release.branchFrom !== undefined &&
        !isEqual(release.models, owner.releases[release.branchFrom]?.models)
      ) {
        failure ??= `Service ${ownerName}@${release.version} must bind the same model names and versions as its branchFrom predecessor`;
      }
    });
    failure ??= validateOwner(owner, ownerName, spec);
  });
  mapValues(spec.aggregateAgents, (nodes, aggregateName) =>
    mapValues(nodes, (node, agentName) => {
      const owner = Object.hasOwn(spec.aggregates, aggregateName)
        ? spec.aggregates[aggregateName]
        : undefined;
      const release = owner?.releases[node.aggregateVersion];
      if (
        release === undefined ||
        spec.aggregates[aggregateName]?.agentVersions[agentName]?.[
          node.agentVersion
        ]?.ownerReleaseVersion !== node.aggregateVersion
      ) {
        failure ??= `Aggregate Node ${aggregateName}.${agentName} has no registered Agent`;
      }
    }),
  );
  mapValues(spec.serviceAgents, (nodes, serviceName) =>
    mapValues(nodes, (node, agentName) => {
      const owner = Object.hasOwn(spec.services, serviceName)
        ? spec.services[serviceName]
        : undefined;
      const release = owner?.releases[node.serviceVersion];
      if (
        release === undefined ||
        owner?.agentVersions[agentName]?.[node.agentVersion]
          ?.ownerReleaseVersion !== node.serviceVersion
      ) {
        failure ??= `Service Node ${serviceName}.${agentName} has no registered Agent`;
      }
    }),
  );
  return failure ?? true;
}

/** Complete normalized declarations before attaching their content identity. */
export const SystemSpecBodySchema = bodySchema.check(
  Schema.makeFilter(validateReferences),
);
export const SystemSpecSchema = Schema.Struct({
  ...systemSpecFields,
  hash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
}).check(Schema.makeFilter(validateReferences));
