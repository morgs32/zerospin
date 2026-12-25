import type { IAnyError } from '@zerospin/error';
import type { CuidFactory, IInferDecodedRow } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type { IIdentityShape } from './makeIdentity.ts';

export type IClaimsSchema = Schema.Struct<
  Readonly<Record<string, Schema.Codec<unknown, unknown>>>
>;

export type IAuthentication<
  ADDRESS,
  C extends Schema.Codec<unknown, unknown>,
  EXTRA extends IClaimsSchema,
  IDENTITY extends IIdentityShape,
> = Readonly<{
  identity: IDENTITY;
  credentialsSchema: C;
  claimsSchema?: EXTRA;
  authenticate(props: { credentials: C['Type'] } & ADDRESS): Effect.Effect<
    {
      identity: IInferDecodedRow<IDENTITY>;
      claims: EXTRA['Type'];
      expiresAt?: number;
    },
    IAnyError,
    CuidFactory
  >;
}>;

export type IAggregateAuthentication<
  C extends Schema.Codec<unknown, unknown> = Schema.Codec<unknown, unknown>,
  EXTRA extends IClaimsSchema = IClaimsSchema,
  IDENTITY extends IIdentityShape = IIdentityShape,
> = IAuthentication<{ aggregateId: string }, C, EXTRA, IDENTITY>;
export type IServiceAuthentication<
  C extends Schema.Codec<unknown, unknown> = Schema.Codec<unknown, unknown>,
  EXTRA extends IClaimsSchema = IClaimsSchema,
  IDENTITY extends IIdentityShape = IIdentityShape,
> = IAuthentication<{}, C, EXTRA, IDENTITY>;

export type IAdmissionRequest = { credentials: unknown; claims?: never };

export type IAggregateAuthenticationRequest = {
  aggregateId: string;
  credentials: unknown;
  claims?: never;
};
