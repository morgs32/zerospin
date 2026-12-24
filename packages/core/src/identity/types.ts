import type { IAnyError } from '@zerospin/error';
import type { CuidFactory, IInferDecodedRow } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type {
  aggregateActorClaimsSchema,
  serviceActorClaimsSchema,
} from './actorClaimsSchema.ts';
import type { IIdentityShape } from './makeIdentity.ts';

export type IClaimsSchema = Schema.Struct<
  Readonly<Record<string, Schema.Codec<unknown, unknown>>>
>;

export type IServiceActorClaimsSchema<EXTRA extends IClaimsSchema> =
  Schema.Struct<typeof serviceActorClaimsSchema.fields & EXTRA['fields']>;
export type IAggregateActorClaimsSchema<EXTRA extends IClaimsSchema> =
  Schema.Struct<typeof aggregateActorClaimsSchema.fields & EXTRA['fields']>;

/** Omitted authentication inherits its predecessor; a supplied policy owns all its extra claims. */
export type IUpdatedActorClaims<
  PREVIOUS extends { authentication: { claimsSchema?: IClaimsSchema } },
  CREDENTIALS,
  EXTRA extends IClaimsSchema,
> = [CREDENTIALS] extends [never]
  ? NonNullable<PREVIOUS['authentication']['claimsSchema']>
  : EXTRA;

export type IServiceAuthentication<
  C extends Schema.Codec<unknown, unknown> = Schema.Codec<unknown, unknown>,
  EXTRA extends IClaimsSchema = IClaimsSchema,
> = Readonly<{
  credentialsSchema: C;
  claimsSchema?: EXTRA;
  authenticate(props: {
    credentials: C['Type'];
  }): Effect.Effect<
    typeof serviceActorClaimsSchema.Type & EXTRA['Type'],
    IAnyError,
    CuidFactory
  >;
}>;

export type IAggregateAuthentication<
  C extends Schema.Codec<unknown, unknown> = Schema.Codec<unknown, unknown>,
  EXTRA extends IClaimsSchema = IClaimsSchema,
  IDENTITY extends IIdentityShape | undefined = undefined,
> = Readonly<{
  identity?: IDENTITY;
  credentialsSchema: C;
  claimsSchema?: EXTRA;
  authenticate(props: {
    aggregateId: string;
    credentials: C['Type'];
  }): Effect.Effect<
    IDENTITY extends IIdentityShape
      ? {
          identity: IInferDecodedRow<IDENTITY>;
          claims: EXTRA['Type'];
          expiresAt?: number;
        }
      : typeof aggregateActorClaimsSchema.Type & EXTRA['Type'],
    IAnyError,
    CuidFactory
  >;
}>;

export type IAdmissionRequest = { credentials: unknown; claims?: never };

export type IAggregateAuthenticationRequest = {
  aggregateId: string;
  credentials: unknown;
  claims?: never;
};
