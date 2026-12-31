import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { ActorDeltaSchema, actorDeltaFields } from './ActorDeltaSchema.ts';
import { ResourceEnvelopeJsonCodec } from './ResourceEnvelopeJsonCodec.ts';
import { SelectionBindingSchema } from './selectionBinding.ts';
import type { IRef } from './types.ts';

// A never-changed selection still needs an explicit initial admission at zero.
export const SelectionPositionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
/** Two rows may use the same ID when they belong to different models. */
export function hasDistinctSelectionRows(
  ...groups: readonly (readonly IRef[])[]
) {
  const idsByModel = new Map<string, Set<string>>();
  for (const rows of groups) {
    for (const { modelName, id } of rows) {
      let ids = idsByModel.get(modelName);
      if (ids === undefined) {
        ids = new Set();
        idsByModel.set(modelName, ids);
      }
      if (ids.has(id)) return false;
      ids.add(id);
    }
  }
  return true;
}

const subscriptionFields = { subscription: Schema.NonEmptyString };
const start = {
  ...subscriptionFields,
  rows: Schema.Array(ResourceEnvelopeJsonCodec).check(
    Schema.makeFilter(rows => {
      return (
        hasDistinctSelectionRows(rows) ||
        'Duplicate model and resource ID in snapshot'
      );
    }),
  ),
};
const delta = {
  ...subscriptionFields,
  previousSourceIndex: SelectionPositionSchema,
  ...actorDeltaFields,
};
const sourceAggregateIdFields = { sourceAggregateId: Schema.NonEmptyString };

export type IPrivateSubscriptionCommandName =
  keyof typeof ServicePublisherSubscriptionPayloads;

export function isPrivateSubscriptionCommandName(
  name: string,
): name is IPrivateSubscriptionCommandName {
  return Object.hasOwn(ServicePublisherSubscriptionPayloads, name);
}

export const ServicePublisherSubscriptionPayloads = {
  startSubscription: Schema.Struct(start),
  applySubscriptionDelta: Schema.Struct(delta),
  endSubscription: Schema.Struct(subscriptionFields),
};

export const AggregatePublisherSubscriptionPayloads = {
  startSubscription: Schema.Struct({ ...start, ...sourceAggregateIdFields }),
  applySubscriptionDelta: Schema.Struct({
    ...delta,
    ...sourceAggregateIdFields,
  }),
  endSubscription: Schema.Struct({
    ...subscriptionFields,
    ...sourceAggregateIdFields,
  }),
};

const subscriptionField = {
  subscription: primitives.json({ schema: subscriptionFields.subscription }),
};
const sourceAggregateIdField = primitives.json({
  schema: sourceAggregateIdFields.sourceAggregateId,
});

export const servicePublisherSubscriptionPayloadShapes = {
  startSubscription: {
    ...subscriptionField,
    rows: primitives.json({ schema: start.rows }),
  },
  applySubscriptionDelta: {
    ...subscriptionField,
    previousSourceIndex: primitives.json({ schema: delta.previousSourceIndex }),
    upserted: primitives.json({ schema: delta.upserted }),
    deleted: primitives.json({ schema: delta.deleted }),
  },
  endSubscription: subscriptionField,
};

export const aggregatePublisherSubscriptionPayloadShapes = {
  startSubscription: {
    ...servicePublisherSubscriptionPayloadShapes.startSubscription,
    sourceAggregateId: sourceAggregateIdField,
  },
  applySubscriptionDelta: {
    ...servicePublisherSubscriptionPayloadShapes.applySubscriptionDelta,
    sourceAggregateId: sourceAggregateIdField,
  },
  endSubscription: {
    ...servicePublisherSubscriptionPayloadShapes.endSubscription,
    sourceAggregateId: sourceAggregateIdField,
  },
};

export const SelectionInputSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Initial'),
    sourceIndex: SelectionPositionSchema,
    changes: ActorDeltaSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal('Delta'),
    sourceIndex: SelectionPositionSchema,
    previousSourceIndex: SelectionPositionSchema,
    changes: ActorDeltaSchema,
  }).check(
    Schema.makeFilter(input => input.sourceIndex > input.previousSourceIndex),
  ),
]);
export type ISelectionInput = typeof SelectionInputSchema.Type;

// Use the same model codecs when the Chain freezes an input and the release replays it.
export const selectionCommandPayload = {
  binding: primitives.json({ schema: SelectionBindingSchema }),
  input: primitives.json({ schema: SelectionInputSchema }),
};

const selectionPrefix = 'importSelection_';

export type ISelectionCommandName = `${typeof selectionPrefix}${string}`;

export function selectionCommandName(actorName: string) {
  return `${selectionPrefix}${actorName}`;
}

export function isSelectionCommand(commandName: string) {
  return commandName.startsWith(selectionPrefix);
}
