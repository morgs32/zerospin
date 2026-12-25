import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { deliveryV1 } from './deliveryV1.ts';
import { receiveEmailV1, workerIdentity } from './receiveEmailV1.ts';

const db = makeQueryDbVersion({ models: { delivery: deliveryV1 } });

export const inboundEmailV1 = makeActor({
  definition: defineAggregateActor({ name: 'inboundEmail' }),
  version: 1,
  authentication: {
    identity: workerIdentity,
    credentialsSchema: Schema.Struct({ token: Schema.String }),
    claimsSchema: Schema.Struct({ mailbox: Schema.String }),
    authenticate: Effect.fn('inboundEmail.authenticate')(function* (props) {
      const { aggregateId, credentials } = props;
      if (credentials.token !== 'delivery-token') {
        return yield* makeZerospinError('invalid-delivery-token');
      }
      // Only the successful delivery fixture needs a one-use credential to
      // prove that a second invocation authenticates on the same binding.
      const mailbox = 'permitted';
      if (aggregateId === mailbox) {
        const verified = yield* Effect.promise(() =>
          env.BUCKET.put('verified/' + mailbox, '', {
            onlyIf: { etagDoesNotMatch: '*' },
          }),
        );
        if (!verified) return yield* makeZerospinError('delivery-token-used');
      }
      return {
        identity: { workerId: 'inbound' },
        claims: { mailbox },
        expiresAt: Date.UTC(2100, 0, 1),
      };
    }),
  },
  authorize: Effect.fn('inboundEmail.authorize')(function* (props) {
    const { claims, aggregateId } = props;
    if (claims.mailbox !== aggregateId) return yield* new ActorAccessDenied();
  }),
  db,
  selections: { delivery: db.findMany(deliveryV1) },
  contracts: { receiveEmail: receiveEmailV1 },
});
