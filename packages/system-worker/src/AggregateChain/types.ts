import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { RetainedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { PublicFailureSchema } from '@zerospin/error';

/** Complete admitted command transported with its bound aggregate owner. */
export type IAdmittedAggregateCommand =
  typeof RetainedAggregateCommandSchema.Type &
    Readonly<{
      /** Internal ordered original delivery only. Never accepted from a Node. */
      sessionAccessRevoked?: true;
      aggregateIndex: number;
      outcome: ICommandOutcome | null;
      payloadFailure?: typeof PublicFailureSchema.Type;
    }>;
