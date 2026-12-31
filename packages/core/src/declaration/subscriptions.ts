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
import { assertNoSubscribedWrites } from '../contracts/assertOperationsUseModels.ts';
import type { IOperationDefinitions } from '../contracts/operationDefinition.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';
import {
  isPrivateSubscriptionCommandName,
  isSelectionCommand,
  selectionCommandName,
} from '../models/selectionInput.ts';
import {
  validateOwnership,
  type ISubscriptionGroups,
} from '../models/selectionModels.ts';
import type { IAnyModels } from '../models/types.ts';
import { isServiceDefinition } from '../service/defineService.ts';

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

export function bindSubscriptions<
  SOURCE extends
    | typeof ServiceSubscriptionSchema.Type
    | typeof AggregateSubscriptionSchema.Type,
  CONTRACTS,
>(
  sources: Readonly<Record<string, SOURCE>>,
  compile: (
    name: string,
    source: SOURCE & { actor: { exposedModels: IAnyModels } },
  ) => CONTRACTS,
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
        const entry = {
          ...source,
          actor,
          contracts: compile(name, { ...source, actor }),
        };
        // An executable declaration can be reused as an authored subscription
        // input. Only its publisher pin participates in authored schema decoding.
        Object.defineProperty(entry, 'contracts', { enumerable: false });
        return Object.freeze(entry);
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
    if (isSelectionCommand(name) || isPrivateSubscriptionCommandName(name)) {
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
export function compileSubscriptionContracts<
  SOURCE extends { version: number; actor: object },
  CONTRACT extends IContractRelease,
>(props: {
  sources: Readonly<Record<string, SOURCE>>;
  modelsByPublisher: ISubscriptionGroups;
  previous:
    | {
        subscriptions: Readonly<Record<string, NoInfer<SOURCE>>>;
        selectionContracts: Readonly<Record<string, NoInfer<CONTRACT>>>;
      }
    | undefined;
  publisher: (source: SOURCE) => object;
  makeContract: (name: string, selection: IAnyModels) => CONTRACT;
}): Readonly<Record<string, CONTRACT>> {
  const { sources, modelsByPublisher, previous, publisher, makeContract } =
    props;
  const contracts = mapValues(sources, (source, namespace) => {
    const name = selectionCommandName(namespace);
    const prior = previous?.subscriptions[namespace];
    const inherited =
      prior?.actor === source.actor &&
      prior.version === source.version &&
      publisher(source) === publisher(prior)
        ? previous?.selectionContracts[name]
        : undefined;
    return inherited ?? makeContract(name, modelsByPublisher[namespace]!);
  });
  return Object.freeze(
    mapKeys(contracts, (_, namespace) => selectionCommandName(namespace)),
  );
}
