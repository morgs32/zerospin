import * as Schema from 'effect/Schema';
import { mapKeys, mapValues } from 'es-toolkit';

import {
  AggregateActorReleaseSchema,
  ServiceActorReleaseSchema,
} from '../actor/constructActor.ts';
import {
  isBackgroundActor,
  isSubscriptionActor,
} from '../actor/isSubscriptionActor.ts';
import { isAggregateDefinition } from '../aggregate/defineAggregate.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { assertNoSubscribedWrites } from '../contracts/assertOperationsUseModels.ts';
import type { IOperationDefinitions } from '../contracts/operationDefinition.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import {
  isSelectionCommand,
  selectionCommandName,
} from '../models/selectionInput.ts';
import { type ISubscriptionGroups } from '../models/selectionModels.ts';
import type { IAnyModels, IModel } from '../models/types.ts';
import { isServiceDefinition } from '../service/defineService.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { VersionSchema } from './VersionSchema.ts';

export const AggregateSubscriptionSchema = Schema.Struct({
  aggregate: Schema.declare(isAggregateDefinition),
  version: VersionSchema,
  actor: AggregateActorReleaseSchema,
});
export const ServiceSubscriptionSchema = Schema.Struct({
  service: Schema.declare(isServiceDefinition),
  version: VersionSchema,
  actor: ServiceActorReleaseSchema,
});

export type IPublisher = {
  readonly subscribable: true;
  readonly exposedModels: IAnyModels;
  readonly authentication?: never;
};
export type IAggregateSubscriptions = Readonly<
  Record<
    string,
    typeof AggregateSubscriptionSchema.Type & { actor: IPublisher }
  >
>;
export type IServiceSubscriptions = Readonly<
  Record<string, typeof ServiceSubscriptionSchema.Type & { actor: IPublisher }>
>;

// Retain exact source references for composition and the authored declarations
// for upgrades. Generated System grants are rebuilt after applying each patch.
type IDeclarations<ACTORS, SOURCE> = {
  actors: ACTORS;
  models: IAnyModels;
  sources: Readonly<Record<string, SOURCE>>;
};
export const aggregateDeclarations = new WeakMap<
  object,
  IDeclarations<
    IAnyAggregateRelease['actors'],
    typeof ServiceSubscriptionSchema.Type
  >
>();
export const serviceDeclarations = new WeakMap<
  object,
  IDeclarations<
    IAnyServiceRelease['actors'],
    typeof AggregateSubscriptionSchema.Type
  >
>();

export function bindSubscriptions(
  sources: Readonly<
    Record<
      string,
      | typeof ServiceSubscriptionSchema.Type
      | typeof AggregateSubscriptionSchema.Type
    >
  >,
) {
  return Object.freeze(
    mapValues(sources, ({ actor }, name) => {
      if (isSubscriptionActor(actor)) {
        if (name !== actor.name) {
          throw new Error(
            `Subscription key ${name} must match Actor ${actor.name}`,
          );
        }
        return Object.freeze({ ...actor.exposedModels });
      }
      if (!isBackgroundActor(actor)) {
        throw new Error(
          `Subscription ${name} requires a read-only Actor without user authentication`,
        );
      }
      throw new Error(
        `Subscription ${name} requires subscribable: true on ${actor.name}@${actor.version}`,
      );
    }),
  );
}

export function subscriptionModels(subscriptions: ISubscriptionGroups) {
  const models: Record<string, IModel> = Object.create(null);
  const names = new Set<string>();
  mapValues(subscriptions, (group, actor) => {
    mapValues(group, (model, key) => {
      if (key !== model.modelName) {
        throw new Error(
          `Expected a canonical exposed model for ${actor}.${key}`,
        );
      }
      if (names.has(key.toLowerCase())) {
        throw new Error(`Duplicate subscribed model ${key}`);
      }
      names.add(key.toLowerCase());
      models[model.modelName] = model;
    });
  });
  return models;
}

export function validateSubscriptionModels(props: {
  owned: IAnyModels;
  selected: IAnyModels;
  contracts: IAnyContracts;
  extensions: Readonly<Record<string, { operations: IOperationDefinitions }>>;
}) {
  const { owned, selected, contracts, extensions } = props;
  for (const name of [...Object.keys(contracts), ...Object.keys(extensions)]) {
    if (isSelectionCommand(name)) {
      throw new Error(`Subscription reserves command ${name}`);
    }
  }
  const names = new Set(Object.keys(selected).map(name => name.toLowerCase()));
  mapValues(owned, (model, name) => {
    if (
      names.has(name.toLowerCase()) ||
      names.has(model.modelName.toLowerCase())
    ) {
      throw new Error(
        `Subscribed model ${name} cannot be owned by the consuming release`,
      );
    }
  });
  assertNoSubscribedWrites(
    [...Object.values(contracts), ...Object.values(extensions)],
    names,
  );
}

// A successor replays commands from its predecessor only while the entire
// binding is unchanged. Equal model shapes alone do not identify the source.
export function inheritedSelectionGrants<
  SOURCE extends { version: number; actor: object },
  ACTOR extends { contracts: IAnyContracts },
>(
  sources: Readonly<Record<string, SOURCE>>,
  previous: IDeclarations<Readonly<Record<string, ACTOR>>, SOURCE> | undefined,
  definition: (source: SOURCE) => object,
  system: ACTOR | undefined,
  predecessor: ACTOR | undefined,
) {
  const inherited = mapValues(sources, (source, name) => {
    const prior = previous?.sources[name];
    return prior?.actor === source.actor &&
      prior.version === source.version &&
      definition(source) === definition(prior)
      ? predecessor?.contracts[selectionCommandName(name)]
      : undefined;
  });
  return {
    contracts: mapKeys(inherited, (_, name) => selectionCommandName(name)),
    system:
      previous &&
      previous.actors.system === system &&
      Object.keys(previous.sources).length === Object.keys(sources).length &&
      Object.values(inherited).every(Boolean)
        ? predecessor
        : undefined,
  };
}
