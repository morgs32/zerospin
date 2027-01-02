import { makeQueryDbVersion } from '@zerospin/sdk';
import {
  defineAggregateActor,
  makeActor,
  upgradeActor,
  upgradeAggregate,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { authorizeMember } from '../../src/zerospin/actors/authorizeMember.ts';
import { authentication } from '../../src/zerospin/authenticate.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Observe the same membership rows as Team.
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';

import { sendDigestV1 } from './sendDigestV1.ts';
import { readAdminChange, scheduledContracts, teamV3 } from './teamV3.ts';

const member = upgradeActor({
  from: teamV3.actors.member,
  version: 4,
  identities: null,
  scheduledContracts: {},
  onEvaluatedCommand: () => Effect.void,
});

const db = makeQueryDbVersion({ models: { membership: membershipV1 } });
const digestMember = makeActor({
  definition: defineAggregateActor({ name: 'digestMember' }),
  version: 1,
  authentication,
  authorize: authorizeMember,
  db,
  identities: db.findMany(membershipV1),
  selections: {},
  scheduledContracts,
  onEvaluatedCommand: ({
    cancelScheduledCommand,
    scheduleCommand,
    command,
    identity,
  }) => {
    if (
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
    return scheduleCommand(sendDigestV1, {
      key,
      at:
        command.outcome.finalizedAt.getTime() +
        (userId === recipientId ? 5000 : 600_000),
      payload: {
        recipientId,
        throughIndex: command.aggregateIndex,
        flavor: 'successor',
      },
    });
  },
});

export const teamV4 = upgradeAggregate({
  rebuildFrom: teamV3,
  version: 4,
  actors: { member, digestMember },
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
