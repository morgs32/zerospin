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
    const release =
      'aggregateName' in command
        ? registered.aggregates[command.aggregateName]?.releases[
            command.aggregateVersion
          ]
        : registered.services[command.serviceName]?.releases[
            command.serviceVersion
          ];
    const actorVersion = release?.actors.system;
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
