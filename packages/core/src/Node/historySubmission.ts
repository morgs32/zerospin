import { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import type { ICommandHistoryEntry } from '../commandHistory/types.ts';
import { StagingOutcomeSchema } from '../contracts/StagingOutcomeSchema.ts';

import type { INodeStream } from './types.ts';

const payload = Schema.fromJsonString(Schema.Json);

/** The original supplies staging evidence only. Omit producer coordinates and claims from the Session projection. */
export function historySubmission(
  original: INodeStream['command'],
  failure: typeof PublicFailureSchema.Type | null,
): ICommandHistoryEntry {
  const {
    id,
    sessionId,
    sessionIndex,
    commandName,
    contractVersion,
    actorName,
    actorVersion,
  } = original;
  return {
    id,
    sessionId,
    sessionIndex,
    commandName,
    contractVersion,
    actorName,
    actorVersion,
    actorCommandIndex: null,
    payload: Schema.decodeSync(payload)(original.payload),
    stagingOutcome: Schema.decodeSync(StagingOutcomeSchema)(
      original.stagingOutcome,
    ),
    outcome:
      failure === null
        ? null
        : {
            phase: 'admission',
            _tag: 'Failure',
            failure: Schema.decodeSync(PublicFailureSchema)(failure),
          },
  };
}
