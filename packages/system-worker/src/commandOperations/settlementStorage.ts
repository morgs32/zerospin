import type { ICommandSettlement } from '@zerospin/core/contracts/buildCommandContinuation';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  decodePendingCommandOutcomeRow,
  pendingCommandOutcomeShape,
} from '../commandOutcomeStorage.js';

export const settlementOutcomeShape = {
  admissionRefused: primitives.integer(),
  ...pendingCommandOutcomeShape,
};

export function encodeSettlementColumns(settlement: ICommandSettlement | null) {
  const refused = settlement?._tag === 'AdmissionRefused';
  return {
    admissionRefused: refused ? 1 : 0,
    ...encodeCommandOutcomeColumns(refused ? null : settlement),
  };
}

const SettlementEvidence = Schema.Union([
  Schema.Struct({
    admissionRefused: Schema.Literal(0),
    outcome: Schema.Unknown,
  }),
  Schema.Struct({ admissionRefused: Schema.Literal(1), outcome: Schema.Null }),
]);

/** A refusal is evidence that admission did not happen, never an execution. */
export function restoreSettlementRow<
  ROW extends {
    admissionRefused: number;
    disposition: string | null;
    result: string | null;
    finalizedAt: number | null;
  },
>(row: ROW) {
  const { admissionRefused, disposition, result, finalizedAt, ...selected } =
    row;
  return Effect.gen(function* () {
    const outcome = yield* decodePendingCommandOutcomeRow({
      disposition,
      result,
      finalizedAt,
    });
    yield* Schema.decodeUnknownEffect(SettlementEvidence)({
      admissionRefused,
      outcome,
    });
    const destinationOutcome: ICommandSettlement | null =
      admissionRefused === 1 ? { _tag: 'AdmissionRefused' } : outcome;
    return { ...selected, destinationOutcome };
  });
}
