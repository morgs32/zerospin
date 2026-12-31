import { defineAggregateContract } from '../contracts/defineAggregateContract.ts';
import { defineServiceContract } from '../contracts/defineServiceContract.ts';
import type { IContractDefinition } from '../contracts/definition.ts';
import { makeContract } from '../contracts/make/makeContract.ts';
import { bindSubscriptionCommand } from '../contracts/subscriptionCommand.ts';
import type {
  AggregateSubscriptionSchema,
  ServiceSubscriptionSchema,
} from '../declaration/subscriptions.ts';

import {
  bindAggregateSelection,
  bindServiceSelection,
  selectionModelProgram,
} from './makeSelectionContract.ts';
import {
  aggregatePublisherSubscriptionPayloadShapes,
  servicePublisherSubscriptionPayloadShapes,
} from './selectionInput.ts';
import type { IAnyModels } from './types.ts';

export function makeServicePublisherSubscriptionContracts(
  subscription: string,
  source: typeof ServiceSubscriptionSchema.Type & {
    actor: { exposedModels: IAnyModels };
  },
) {
  return makeSubscriptionContracts({
    scope: {
      subscription,
      publisherName: source.service.name,
      publisherVersion: source.version,
    },
    selection: source.actor.exposedModels,
    define: defineAggregateContract,
    bind: bindServiceSelection,
    payloads: servicePublisherSubscriptionPayloadShapes,
  });
}

export function makeAggregatePublisherSubscriptionContracts(
  subscription: string,
  source: typeof AggregateSubscriptionSchema.Type & {
    actor: { exposedModels: IAnyModels };
  },
) {
  return makeSubscriptionContracts({
    scope: {
      subscription,
      publisherName: source.aggregate.name,
      publisherVersion: source.version,
    },
    selection: source.actor.exposedModels,
    define: defineServiceContract,
    bind: bindAggregateSelection,
    payloads: aggregatePublisherSubscriptionPayloadShapes,
  });
}

function makeSubscriptionContracts<
  DEFINITION extends IContractDefinition,
>(props: {
  scope: {
    subscription: string;
    publisherName: string;
    publisherVersion: number;
  };
  selection: IAnyModels;
  define: (name: string) => DEFINITION;
  bind: typeof bindServiceSelection | typeof bindAggregateSelection;
  payloads:
    | typeof aggregatePublisherSubscriptionPayloadShapes
    | typeof servicePublisherSubscriptionPayloadShapes;
}) {
  const { scope, selection, define, bind, payloads } = props;
  const { models, operations, record } = selectionModelProgram(selection, bind);
  const common = { version: 1, models, operations } as const;

  return Object.freeze({
    startSubscription: bindSubscriptionCommand(
      makeContract({
        ...common,
        definition: define('startSubscription'),
        payload: payloads.startSubscription,
        program: input =>
          record(input, {
            aggregateId:
              'sourceAggregateId' in input.payload
                ? input.payload.sourceAggregateId
                : undefined,
            replace: true,
            upserted: input.payload.rows,
            deleted: [],
          }),
      }),
      scope,
    ),
    applySubscriptionDelta: bindSubscriptionCommand(
      makeContract({
        ...common,
        definition: define('applySubscriptionDelta'),
        payload: payloads.applySubscriptionDelta,
        program: input =>
          record(input, {
            aggregateId:
              'sourceAggregateId' in input.payload
                ? input.payload.sourceAggregateId
                : undefined,
            replace: false,
            upserted: input.payload.upserted,
            deleted: input.payload.deleted,
          }),
      }),
      scope,
    ),
    endSubscription: bindSubscriptionCommand(
      makeContract({
        ...common,
        definition: define('endSubscription'),
        payload: payloads.endSubscription,
        program: input =>
          record(input, {
            aggregateId:
              'sourceAggregateId' in input.payload
                ? input.payload.sourceAggregateId
                : undefined,
            replace: true,
            upserted: [],
            deleted: [],
          }),
      }),
      scope,
    ),
  });
}
