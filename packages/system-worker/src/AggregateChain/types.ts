import type { IActorAccess } from '@zerospin/core/actor/ActorAccessSchema';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { RetainedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { PublicFailureSchema } from '@zerospin/error';

/** Complete admitted command transported with its bound aggregate owner. */
export type IAdmittedAggregateCommand =
  typeof RetainedAggregateCommandSchema.Type &
    Readonly<{
      aggregateIndex: number;
      actorAccess?: IActorAccess;
      outcome: ICommandOutcome | null;
      payloadFailure?: typeof PublicFailureSchema.Type;
    }>;
