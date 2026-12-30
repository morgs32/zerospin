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
import { validateOwnership } from '../models/selectionModels.ts';
import type { IAnyModels } from '../models/types.ts';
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

// Only the generated System Actor replaces an authored declaration. Keep the
// original so an upgrade can remove a subscription without losing other grants.
export const authoredSystemActors = new WeakMap<
  object,
  IAnyAggregateRelease['actors'][string] | IAnyServiceRelease['actors'][string]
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
    mapValues(sources, (source, name) => {
      const { actor } = Object.freeze(source);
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
  const names = validateOwnership(owned, selected);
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
  previous: Readonly<Record<string, NoInfer<SOURCE>>> | undefined,
  definition: (source: SOURCE) => object,
  system: ACTOR | undefined,
  predecessor: ACTOR | undefined,
) {
  const inherited = mapValues(sources, (source, name) => {
    const prior = previous?.[name];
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
      predecessor &&
      authoredSystemActors.get(predecessor) === system &&
      Object.keys(previous).length === Object.keys(sources).length &&
      Object.values(inherited).every(Boolean)
        ? predecessor
        : undefined,
  };
}
