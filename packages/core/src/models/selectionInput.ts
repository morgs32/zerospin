import * as Schema from 'effect/Schema';

import { ActorDeltaSchema } from './ActorDeltaSchema.ts';

// A never-changed selection still needs an explicit initial admission at zero.
const selectionPosition = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const SelectionInputSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Initial'),
    sourceIndex: selectionPosition,
    changes: ActorDeltaSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal('Delta'),
    sourceIndex: selectionPosition,
    previousSourceIndex: selectionPosition,
    changes: ActorDeltaSchema,
  }).check(
    Schema.makeFilter(input => input.sourceIndex > input.previousSourceIndex),
  ),
]);
export type ISelectionInput = typeof SelectionInputSchema.Type;
