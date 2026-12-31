import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { ActorDeltaSchema, actorDeltaFields } from './ActorDeltaSchema.ts';
import { ResourceEnvelopeJsonCodec } from './ResourceEnvelopeJsonCodec.ts';
import { SelectionBindingSchema } from './selectionBinding.ts';

// A never-changed selection still needs an explicit initial admission at zero.
export const SelectionPositionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
const subscriptionFields = { subscription: Schema.NonEmptyString };
const start = {
  ...subscriptionFields,
  rows: Schema.Array(ResourceEnvelopeJsonCodec),
};
const delta = {
  ...subscriptionFields,
  previousSourceIndex: SelectionPositionSchema,
  ...actorDeltaFields,
};
const sourceAggregateIdFields = { sourceAggregateId: Schema.NonEmptyString };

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
