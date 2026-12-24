import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { prefixId } from '@zerospin/core/models/prefixId';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { moderatorIdentity } from './identities.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';

const models = {
  membership: membershipV1,
  message: messageV1,
  messageAttachment: messageAttachmentV1,
};
const db = makeQueryDbVersion({ models });

export const moderatorV1 = makeAggregateActorRelease(
  defineAggregateActor({ name: 'moderator' }),
  {
    version: 1,
    authentication: {
      identity: moderatorIdentity,
      credentialsSchema: Schema.Struct({ assertion: Schema.String }),
      claimsSchema: Schema.Struct({ role: Schema.String }),
      authenticate: Effect.fn('moderator.authenticate')(function* (props) {
        const { aggregateId, credentials } = props;
        const { assertion } = credentials;
        const timed =
          aggregateId === 'renewal' || aggregateId === 'idle-reader';
        if (
          assertion !== 'bob-moderator' &&
          assertion !== 'bob-reader' &&
          !(
            timed &&
            ['bob-renewed', 'bob-no-expiry', 'bob-moved'].includes(assertion)
          )
        ) {
          return yield* makeZerospinError('moderator-assertion-invalid');
        }
        const facts = {
          identity: {
            userId: 'user_bob',
            organizationId:
              assertion === 'bob-moved' ? 'org_other' : 'org_acme',
          },
          claims: { role: assertion === 'bob-reader' ? 'reader' : 'moderator' },
        };
        if (!timed || assertion === 'bob-no-expiry') {
          return facts;
        }
        // Repeating a timed assertion never moves its deadline.
        return {
          ...facts,
          expiresAt: Date.UTC(
            2100,
            0,
            1,
            assertion === 'bob-moderator' ? 0 : 1,
          ),
        };
      }),
    },
    authorize: Effect.fn('moderator.authorize')(function* (props) {
      const { db, identity, claims } = props;
      if (
        identity.organizationId !== 'org_acme' ||
        claims.role !== 'moderator'
      ) {
        return yield* new SessionAccessDenied();
      }
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: prefixId(membershipV1, identity.userId) } },
      });
      if (!member) return yield* new SessionAccessDenied();
    }),
    initialize: Effect.fn('moderator.initialize')(function* (props) {
      const { aggregateId, identity, executeCommand } = props;
      if (!['renewal', 'opening', 'opening-conflict'].includes(aggregateId)) {
        return;
      }
      // Every invocation issues a command, even when the welcome message already exists.
      const outcome = yield* executeCommand({
        commandName: 'sendMessage',
        contractVersion: 2,
        payload: {
          messageId: 'msg_welcome',
          senderUserId: identity.userId,
          body: 'Welcome!',
          attachments: [],
        },
      });
      if (outcome.result._tag === 'Failure') {
        return yield* makeZerospinError('welcome-message-failed');
      }
    }),
    db,
    exposedModels: models,
    selections: {
      membership: db.findMany(membershipV1),
      message: db.findMany(messageV1),
      messageAttachment: db.findMany(messageAttachmentV1),
    },
    contracts: { sendMessage: sendMessageV2 },
  },
);
