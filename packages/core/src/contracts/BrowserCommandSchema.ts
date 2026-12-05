import { PublicFailureSchema } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { ActorDeltaSchema } from '../models/ActorDeltaSchema.ts';

export const BrowserCommandSchema = Schema.Struct({
  pushIndex: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
    ),
  ),
  id: makeAbbreviationIdSchema('cmd'),
  commandName: Schema.String,
  delta: ActorDeltaSchema,
  failure: Schema.NullOr(PublicFailureSchema),
});
export type IBrowserCommand = typeof BrowserCommandSchema.Type;
