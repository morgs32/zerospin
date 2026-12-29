import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { memberAccountV1 } from '../chain-command-delivery/memberAccountV1.ts';

export const unpinnedMemberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db: memberAccountV1.actors.member.db,
  authentication: memberAccountV1.actors.member.authentication,
  selections: {},
  accessSchema: Schema.Struct({ role: Schema.String }),
  authorize: () => Effect.succeed({ role: 'reader' }),
});
