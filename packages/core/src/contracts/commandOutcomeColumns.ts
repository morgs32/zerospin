import { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';

import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from './CommandOutcomeSchema.ts';

export interface ICommandOutcomeColumns {
  readonly disposition: string | null;
  readonly result: string | null;
  readonly finalizedAt: number | null;
}

// ECMAScript Date represents exactly this inclusive millisecond range.
const finalizedAt = Schema.Int.check(
  Schema.isBetween({
    minimum: -8_640_000_000_000_000,
    maximum: 8_640_000_000_000_000,
  }),
);

const pending = { disposition: null, result: null, finalizedAt: null } as const;

/** SQL NULL marks absence. A completed JSON null is the four-character text "null". */
const columns = Schema.Union([
  Schema.Struct({
    disposition: Schema.Null,
    result: Schema.Null,
    finalizedAt: Schema.Null,
  }),
  Schema.Struct({
    disposition: Schema.Literal('Success'),
    result: Schema.fromJsonString(Schema.Json),
    finalizedAt,
  }),
  Schema.Struct({
    disposition: Schema.Literal('Failure'),
    result: Schema.fromJsonString(PublicFailureSchema),
    finalizedAt,
  }),
]);

export const CommandOutcomeColumnsSchema = columns.pipe(
  Schema.decodeTo(Schema.NullOr(Schema.toType(CommandOutcomeSchema)), {
    decode: SchemaGetter.transform((row): ICommandOutcome | null =>
      row.disposition === null
        ? null
        : row.disposition === 'Success'
          ? {
              _tag: 'Success',
              success: row.result,
              finalizedAt: new Date(row.finalizedAt),
            }
          : {
              _tag: 'Failure',
              failure: row.result,
              finalizedAt: new Date(row.finalizedAt),
            },
    ),
    encode: SchemaGetter.transform((outcome): typeof columns.Type =>
      outcome === null
        ? pending
        : outcome._tag === 'Success'
          ? {
              disposition: 'Success',
              result: outcome.success,
              finalizedAt: outcome.finalizedAt.getTime(),
            }
          : {
              disposition: 'Failure',
              result: outcome.failure,
              finalizedAt: outcome.finalizedAt.getTime(),
            },
    ),
  }),
);

const strict = { onExcessProperty: 'error' } as const;
type IFinalColumns = Exclude<typeof columns.Encoded, typeof pending>;

export function encodeCommandOutcomeColumns(
  outcome: ICommandOutcome,
): IFinalColumns;
export function encodeCommandOutcomeColumns(
  outcome: ICommandOutcome | null,
): typeof columns.Encoded;
export function encodeCommandOutcomeColumns(outcome: ICommandOutcome | null) {
  return Schema.encodeSync(CommandOutcomeColumnsSchema, strict)(outcome);
}

export function decodeCommandOutcomeColumns({
  disposition,
  result,
  finalizedAt,
}: ICommandOutcomeColumns) {
  return Schema.decodeUnknownSync(
    CommandOutcomeColumnsSchema,
    strict,
  )({ disposition, result, finalizedAt });
}
