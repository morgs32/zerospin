import {
  makeIdentity,
  makeQueryDbVersion,
  prefixId,
  primitives,
} from '@zerospin/sdk';
import {
  defineAggregateActor,
  makeActor,
  upgradeActor,
  upgradeAggregate,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Observe the same membership rows as Team.
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';

import { sendDigestV1 } from './sendDigestV1.ts';
import { readAdminChange, scheduledContracts, teamV3 } from './teamV3.ts';

const member = upgradeActor({
  from: teamV3.actors.member,
  version: 4,
  onEvaluatedCommand: ({
    cancelScheduledCommand,
    scheduleCommand,
    command,
    identity,
  }) => {
    if (
      identity.userId === 'user_bob' ||
      command.commandName !== 'setTeamAdmin' ||
      command.outcome._tag !== 'Success'
    ) {
      return Effect.void;
    }
    const { userId, admin } = readAdminChange(command.payload);
    const recipientId = identity.userId;
    const key = `digest/${recipientId}`;
    if (!admin) {
      return userId === recipientId ? cancelScheduledCommand(key) : Effect.void;
    }
    if (userId !== 'user_bob') return Effect.void;
    return scheduleCommand(sendDigestV1, {
      key,
      at: command.outcome.finalizedAt.getTime() + 5000,
      payload: {
        recipientId,
        throughIndex: command.aggregateIndex,
        flavor: 'successor',
      },
    });
  },
});

// The successor observes Bob's job from a different Actor address, with the same authored occurrence key.
const bobDigest = makeActor({
  definition: defineAggregateActor({ name: 'bobDigest' }),
  version: 1,
  ownerWide: {
    identityShape: makeIdentity({ recipient: primitives.text() }),
    identity: { recipient: 'user_bob' },
  },
  db: makeQueryDbVersion({ models: { membership: membershipV1 } }),
  selections: {},
  scheduledContracts,
  onEvaluatedCommand: ({ db, scheduleCommand, command, identity }) =>
    Effect.gen(function* () {
      if (
        command.commandName !== 'setTeamAdmin' ||
        command.outcome._tag !== 'Success'
      ) {
        return;
      }
      const { userId, admin } = readAdminChange(command.payload);
      if (!admin) return;
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: prefixId(membershipV1, identity.recipient) } },
      });
      if (!member) return;
      yield* scheduleCommand(sendDigestV1, {
        key: `digest/${identity.recipient}`,
        at:
          command.outcome.finalizedAt.getTime() +
          (userId === 'user_bob' ? 5000 : 600_000),
        payload: {
          recipientId: identity.recipient,
          throughIndex: command.aggregateIndex,
          flavor: 'successor',
        },
      });
    }),
});

export const teamV4 = upgradeAggregate({
  rebuildFrom: teamV3,
  version: 4,
  actors: { member, bobDigest },
  scheduledContracts,
  onEvaluatedCommand: ({ scheduleCommand, command }) => {
    if (
      command.commandName !== 'setTeamAdmin' ||
      command.outcome._tag !== 'Success'
    ) {
      return Effect.void;
    }
    const { userId, admin } = readAdminChange(command.payload);
    return userId === 'user_bob' && admin
      ? scheduleCommand(sendDigestV1, {
          key: 'digest/team',
          at: command.outcome.finalizedAt.getTime() + 5000,
          payload: {
            recipientId: 'team',
            throughIndex: command.aggregateIndex,
            flavor: 'successor',
          },
        })
      : Effect.void;
  },
});
