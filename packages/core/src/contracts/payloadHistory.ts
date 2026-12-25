import { mapParseError, type IZerospinError } from '@zerospin/error';
import { makeShapeCodecs, type IInferDecodedRow } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { IClaimsSchema } from '../identity/types.ts';

export interface IPayloadHistory {
  readonly actorName: string;
  readonly actorVersion: number;
  facts<IDENTITY extends IIdentityShape, CLAIMS extends IClaimsSchema>(schema: {
    identity: IDENTITY;
    claimsSchema: CLAIMS;
  }): Effect.Effect<
    | { identity: IInferDecodedRow<IDENTITY>; claims: CLAIMS['Type'] }
    | undefined,
    IZerospinError<'actor-facts-invalid'>
  >;
}

/** Read decoded source facts explicitly, without importing an executable Actor into a contract. */
export function payloadHistory(
  command: { kind: string; actorName?: string; actorVersion?: number },
  original: Readonly<Record<string, unknown>> | undefined,
): IPayloadHistory | undefined {
  const { kind, actorName, actorVersion } = command;
  if (
    kind !== 'actor' ||
    actorName === undefined ||
    actorVersion === undefined
  ) {
    return;
  }
  return {
    actorName,
    actorVersion,
    facts(schema) {
      if (!original) return Effect.succeed(undefined);
      const { identity, claimsSchema } = schema;
      return Effect.all({
        identity: Schema.decodeUnknownEffect(
          makeShapeCodecs(identity).decodedSchema,
        )(original.identity, { onExcessProperty: 'error' }),
        claims: Schema.decodeUnknownEffect(Schema.toType(claimsSchema))(
          original.claims,
          { onExcessProperty: 'error' },
        ),
      }).pipe(
        mapParseError({
          code: 'actor-facts-invalid',
          prefix: 'Verified Actor facts do not match the requested history',
        }),
      );
    },
  };
}
