import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import { isOrdinaryContract } from '../contracts/make/constructContractRelease.ts';
import type {
  IAggregateCommand,
  ICommandAdmissionInput,
  IServiceCommand,
} from '../contracts/types.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

type IAuthenticatedCommand = Extract<
  IAggregateCommand | IServiceCommand,
  { actorName: string }
>;

export function isAuthenticatedActorCommand(
  command: ICommandAdmissionInput<IAggregateCommand | IServiceCommand>,
): command is ICommandAdmissionInput<IAuthenticatedCommand> {
  return 'actorName' in command;
}

/** Only the addressed Actor's active grant can supply a fresh payload decoder.
 * Deprecated grants remain available to historical execution alone. */
export const resolveActorAdmission = Effect.fn('resolveActorAdmission')(
  function* (props: {
    release: IAnyAggregateRelease | IAnyServiceRelease;
    command: ICommandAdmissionInput<IAuthenticatedCommand>;
  }) {
    const { release, command } = props;
    const { actorName, actorVersion, commandName, contractVersion, origin } =
      command;
    const addressed =
      'aggregateName' in command
        ? release.name === command.aggregateName &&
          release.version === command.aggregateVersion
        : release.name === command.serviceName &&
          release.version === command.serviceVersion;
    if (
      !addressed ||
      actorName === 'system' ||
      !Object.hasOwn(release.actors, actorName)
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    const actor:
      | IAnyAggregateActorRelease
      | IAnyServiceActorRelease
      | undefined = release.actors[actorName];
    if (
      actor?.name !== actorName ||
      actor.version !== actorVersion ||
      !actor.authentication ||
      !actor.claimsSchema ||
      (origin === 'session' && !actor.session)
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    const contract =
      origin === 'initialization'
        ? actor.session?.initialize?.command
        : Object.hasOwn(actor.contracts, commandName)
          ? actor.contracts[commandName]
          : undefined;
    if (
      contract?.commandName !== commandName ||
      contract.version !== contractVersion ||
      !isOrdinaryContract(contract)
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    return {
      actor,
      contract,
      claimsSchema:
        origin !== 'session'
          ? directActorFacts(actor.authentication)
          : actor.claimsSchema,
    };
  },
);
