import {
  CommandOutcomeColumnsSchema,
  encodeCommandOutcomeColumns,
  type ICommandOutcomeColumns,
} from '@zerospin/core/contracts/commandOutcomeColumns';
import {
  CommandRecipientSchema,
  type ICommandResolution,
} from '@zerospin/core/contracts/CommandResolutionSchema';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { pendingCommandOutcomeShape } from '../commandOutcomeStorage.js';

export const resolutionOutboxShape = {
  recipient: primitives.json({
    schema: CommandRecipientSchema,
    nullable: true,
  }),
  ...pendingCommandOutcomeShape,
};

export function encodePendingResolution(resolution: ICommandResolution | null) {
  if (!resolution)
    return { recipient: null, ...encodeCommandOutcomeColumns(null) };
  const { outcome, ...recipient } = resolution;
  return { recipient, ...encodeCommandOutcomeColumns(outcome) };
}

/** A selected row may omit private evidence, but never retain just the recipient or the result. */
export function restorePendingResolution<
  ROW extends ICommandOutcomeColumns & {
    recipient: typeof CommandRecipientSchema.Type | null;
  },
>(row: ROW) {
  const { recipient, disposition, result, finalizedAt, ...selected } = row;
  return Schema.decodeUnknownEffect(CommandOutcomeColumnsSchema, {
    onExcessProperty: 'error',
  })({ disposition, result, finalizedAt }).pipe(
    Effect.map(outcome => ({
      ...selected,
      commandResolution:
        !recipient && !outcome ? null : { ...recipient, outcome },
    })),
  );
}
