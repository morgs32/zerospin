import type {
  RecordedAggregateAdmissionSchema,
  RecordedServiceAdmissionSchema,
} from '@zerospin/core/contracts/CommandSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

export type IRecordedInput =
  | Omit<
      typeof RecordedAggregateAdmissionSchema.Type,
      'kind' | 'actorName' | 'actorVersion'
    >
  | Omit<
      typeof RecordedServiceAdmissionSchema.Type,
      'kind' | 'actorName' | 'actorVersion'
    >;

/** Only the addressed release selects the System Actor version for a recorded operation. */
export const recordedAuthority = Effect.fn('recordedAuthority')(
  function* (props: { command: IRecordedInput; registered: ISystemSpec }) {
    const { command, registered } = props;
    const { name, version, owner } =
      'aggregateName' in command
        ? {
            name: command.aggregateName,
            version: command.aggregateVersion,
            owner: registered.aggregates[command.aggregateName],
          }
        : {
            name: command.serviceName,
            version: command.serviceVersion,
            owner: registered.services[command.serviceName],
          };
    const release = owner?.releases[version];
    const actorVersion = release?.actors.system;
    const actor =
      actorVersion === undefined
        ? undefined
        : owner?.actorVersions.system?.[actorVersion];
    const contractVersion = release?.contracts[command.commandName];
    const contract =
      contractVersion === undefined
        ? undefined
        : owner?.contractVersions[command.commandName]?.[contractVersion];
    // A missing declaration cannot prove that the release withheld a grant.
    if (
      release?.name !== name ||
      release.version !== version ||
      contract?.commandName !== command.commandName ||
      contract.version !== contractVersion ||
      (actorVersion !== undefined &&
        (actor?.name !== 'system' ||
          actor.version !== actorVersion ||
          actor.authentication !== undefined))
    ) {
      return yield* makeZerospinError('command-admission-contract-unavailable');
    }
    if (actorVersion === undefined) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    return {
      kind: 'actor' as const,
      actorName: 'system' as const,
      actorVersion,
    };
  },
);
