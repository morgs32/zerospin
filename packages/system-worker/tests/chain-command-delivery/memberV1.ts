import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { directory } from '../declarations/aggregates/directoryV1.ts';

import { update } from './updateV1.ts';

export const guardCalls: { role: string; keys: string[] }[] = [];
export const member = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db: viewerV1.db,
  authentication: viewerV1.authentication,
  selections: {},
  exposedModels: {},
  session: {},
  contracts: { update },
  aggregateApis: { directory },
  accessSchema: Schema.Struct({ role: Schema.NonEmptyString }),
  authorize: ({ aggregateId, identity, aggregateApis }) =>
    Effect.gen(function* () {
      const result = yield* aggregateApis
        .directory(aggregateId)
        .role({ userId: identity.userId });
      if (result._tag === 'Failure') return yield* Effect.fail(result.failure);
      const role = result.success;
      if (role === 'removed') return yield* new ActorAccessDenied();
      return { role, ignored: identity.userId };
    }),
  guards: {
    update: props =>
      Effect.gen(function* () {
        const role = yield* props.access.role;
        guardCalls.push({ role, keys: Object.keys(props).sort() });
        if (role !== 'writer') return yield* makeZerospinError('read-only');
      }),
  },
});
