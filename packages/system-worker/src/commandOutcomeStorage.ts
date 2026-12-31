import { CommandOutcomeColumnsSchema } from '@zerospin/core/contracts/commandOutcomeColumns';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/** A finalized publication always has the entire tuple. A Chain can also have pending positions. */
export const commandOutcomeShape = {
  disposition: primitives.text(),
  result: primitives.text(),
  finalizedAt: primitives.integer(),
};
export const pendingCommandOutcomeShape = {
  disposition: primitives.text({ nullable: true }),
  result: primitives.text({ nullable: true }),
  finalizedAt: primitives.integer({ nullable: true }),
};

/** Project only execution columns so the same boundary can decode any retained row. */
export function decodePendingCommandOutcomeRow(row: {
  disposition?: unknown;
  result?: unknown;
  finalizedAt?: unknown;
}) {
  const { disposition, result, finalizedAt } = row;
  return Schema.decodeUnknownEffect(CommandOutcomeColumnsSchema, {
    onExcessProperty: 'error',
  })({ disposition, result, finalizedAt });
}

export const decodeFinalCommandOutcomeRow = (row: {
  disposition?: unknown;
  result?: unknown;
  finalizedAt?: unknown;
}) =>
  decodePendingCommandOutcomeRow(row).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.toType(CommandOutcomeSchema)),
    ),
  );
