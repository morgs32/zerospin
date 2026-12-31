import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { directory } from '../declarations/aggregates/directoryV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { reserve } from './reserveV1.ts';

const queries = makeQueryDbVersion({ models: { reservation } });
export const guardCalls: { role: string; keys: string[] }[] = [];
export const reader = makeActor({
  definition: defineServiceActor({ name: 'reader' }),
  version: 1,
  db: queries,
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.String,
    claimsSchema: Schema.Struct({ organization: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({
        identity: { userId: credentials },
        claims: { organization: 'red' },
      }),
  },
  aggregateApis: { directory },
  accessSchema: Schema.Struct({
    role: Schema.NonEmptyString,
    permissions: Schema.mutable(Schema.Array(Schema.NonEmptyString)),
  }),
  authorize: ({ identity, claims, aggregateApis }) =>
    Effect.gen(function* () {
      const result = yield* aggregateApis
        .directory(claims.organization)
        .role({ userId: identity.userId });
      if (result._tag === 'Failure') return yield* Effect.fail(result.failure);
      const role = result.success;
      if (role === 'removed') return yield* new ActorAccessDenied();
      return { role, permissions: [role], ignored: claims.organization };
    }),
  selections: { reservation: queries.findMany(reservation) },
  exposedModels: { reservation },
  session: {},
  contracts: { reserve },
  guards: {
    reserve: props =>
      Effect.gen(function* () {
        const role = yield* props.access.role;
        guardCalls.push({ role, keys: Object.keys(props).sort() });
        // Mutating an authored value must leave the saved policy decision intact.
        (yield* props.access.permissions).pop();
        if (role !== 'writer') return yield* makeZerospinError('read-only');
      }),
  },
});
