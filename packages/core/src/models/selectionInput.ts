import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { ActorDeltaSchema } from './ActorDeltaSchema.ts';
import { SelectionBindingSchema } from './selectionBinding.ts';

// A never-changed selection still needs an explicit initial admission at zero.
export const SelectionPositionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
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

export function selectionCommandName(namespace: string) {
  return `${selectionPrefix}${namespace}`;
}

export function isSelectionCommand(commandName: string) {
  return commandName.startsWith(selectionPrefix);
}
