import type { IShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import type { IAggregateContracts } from '../contracts/types.ts';
import type { aggregateActorClaimsSchema } from '../identity/actorClaimsSchema.ts';
import { IdentityBindingsSchema } from '../identity/IdentityBindingsSchema.ts';
import type { IIdentityField } from '../identity/makeIdentity.ts';
import type { IInferPayloadInput } from '../models/types.ts';

import type { IAggregateSessionLock } from './AggregateSessionLockSchema.ts';

type IProtectedKeys<SHAPE extends IShape> = {
  [K in keyof SHAPE]: SHAPE[K] extends IIdentityField ? K : never;
}[keyof SHAPE];

/** Forbid protected keys even on an already typed object with extra properties. */
export type IAggregateSessionPayload<SHAPE extends IShape> = IInferPayloadInput<
  Omit<SHAPE, IProtectedKeys<SHAPE>>
> & {
  [K in IProtectedKeys<SHAPE>]?: never;
};

// A continuation of the exact open, kept out of command and storage identity.
export const AggregateSessionOpenProofSchema = Schema.Struct({
  expiresAt: Schema.NullOr(Schema.Finite),
  signature: Schema.NonEmptyString,
});
export type IAggregateSessionOpenProof =
  typeof AggregateSessionOpenProofSchema.Type;

export const SessionIdentityClaimsSchema = Schema.Struct({
  aggregateId: Schema.String,
  projection: Schema.Record(Schema.String, Schema.String),
  identity: Schema.Record(Schema.String, Schema.Json),
  claims: Schema.Record(Schema.String, Schema.Json),
  expiresAt: Schema.optionalKey(Schema.Finite),
  identityBindings: IdentityBindingsSchema,
});

export type IDefaultSessionClaimsSchema<CONTRACTS extends IAggregateContracts> =
  [
    {
      [K in keyof CONTRACTS]: IProtectedKeys<CONTRACTS[K]['payload']>;
    }[keyof CONTRACTS],
  ] extends [never]
    ? typeof aggregateActorClaimsSchema
    : typeof SessionIdentityClaimsSchema;

/** The browser can check completeness and the exact release without importing an Actor. */
export function sessionIdentityClaimsSchema(
  contracts: IAggregateSessionLock['contracts'],
) {
  return SessionIdentityClaimsSchema.check(
    Schema.makeFilter(({ identity, identityBindings, claims, projection }) => {
      for (const key of Object.keys(projection)) {
        const value = Object.hasOwn(identity, key)
          ? identity[key]
          : claims[key];
        if (projection[key] !== value) return false;
      }
      for (const name of Object.keys(identityBindings)) {
        if (!Object.hasOwn(contracts, name)) return false;
      }
      for (const contract of Object.values(contracts)) {
        const protectedFields = contract.protectedKeys ?? [];
        const grant = identityBindings[contract.commandName];
        if (!protectedFields.length) {
          if (grant !== undefined) return false;
          continue;
        }
        if (
          grant === undefined ||
          grant.contractVersion !== contract.version ||
          Object.keys(grant.identityBindings).length !== protectedFields.length
        ) {
          return false;
        }
        for (const field of protectedFields) {
          const source = grant.identityBindings[field];
          if (source === undefined || !Object.hasOwn(identity, source)) {
            return false;
          }
        }
      }
      return true;
    }),
  );
}
