import { mapParseError, type IAnyError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IContinuationRelease } from './continuation.ts';
import type { EncodedContinuationPayloadSchema } from './ContinuationPayloadSchema.ts';

/** Preserve the original wire values while checking the declared transformations and refinements. */
export const encodeFrozenInput = Effect.fn('encodeFrozenInput')(
  function* (props: {
    codec: Schema.Codec<unknown, unknown>;
    payload: unknown;
    outcome: unknown;
  }): Effect.fn.Return<string, IAnyError> {
    const { codec, payload, outcome } = props;
    const encoded = yield* Schema.encodeUnknownEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )({ payload, outcome }).pipe(
      mapParseError({
        code: 'encode-command-payload-failed',
        prefix: 'Invalid frozen continuation input',
      }),
    );
    yield* Schema.decodeUnknownEffect(codec)(encoded, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'validate-command-payload-failed',
        prefix: 'Invalid continuation input',
      }),
    );
    return encoded;
  },
);

export const encodeContinuationPayload = Effect.fn('encodeContinuationPayload')(
  function* (props: {
    contract: IContinuationRelease;
    payload: unknown;
    outcome: unknown;
  }): Effect.fn.Return<
    typeof EncodedContinuationPayloadSchema.Type,
    IAnyError
  > {
    const { contract, payload, outcome } = props;
    const encoded = yield* encodeFrozenInput({
      codec: contract.continuationCodec,
      payload,
      outcome,
    });
    return {
      commandName: contract.commandName,
      contractVersion: contract.version,
      payload: encoded,
    };
  },
);
