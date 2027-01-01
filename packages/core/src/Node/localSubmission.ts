import { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { StagingOutcomeSchema } from '../contracts/StagingOutcomeSchema.ts';

import type { INodeStream } from './types.ts';

const payload = Schema.fromJsonString(Schema.Json);

/** Read original local evidence without exposing credentials or storage bindings. */
export function localSubmission(
  original: INodeStream['command'],
  failure: typeof PublicFailureSchema.Type | null,
) {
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
    payload: Schema.decodeSync(payload)(original.payload),
    stagingOutcome: Schema.decodeSync(StagingOutcomeSchema)(
      original.stagingOutcome,
    ),
    outcome:
      failure === null
        ? null
        : {
            phase: 'admission' as const,
            _tag: 'Failure' as const,
            failure: Schema.decodeSync(PublicFailureSchema)(failure),
          },
  };
}
