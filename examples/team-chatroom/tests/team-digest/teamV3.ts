import * as sdk from '@zerospin/sdk';
import {
  defineAggregateActor,
  makeActor,
  upgradeActor,
  upgradeAggregate,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Load only this example's predecessor release in the owner Worker.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

import { deliverDigestV1 } from './deliverDigestV1.ts';
import { sendDigestV1 } from './sendDigestV1.ts';

const scheduledContracts = { sendDigest: sendDigestV1 };
const member = upgradeActor({
  from: teamV2.actors.member,
  version: 3,
  scheduledContracts,
  onEvaluatedCommand: ({ scheduleCommand, command, identity }) =>
    command.commandName === 'setTeamAdmin' ||
    command.commandName === 'removeTeamMember'
      ? scheduleCommand(sendDigestV1, {
          key: 'digest',
          at:
            command.outcome.finalizedAt.getTime() +
            (command.commandName === 'setTeamAdmin' ? 0 : 600_000),
          payload: {
            recipientId: identity.userId,
            throughIndex: command.aggregateIndex,
          },
        })
      : Effect.void,
});
const teamDigest = makeActor({
  definition: defineAggregateActor({ name: 'teamDigest' }),
  version: 1,
  ownerWide: {
    identityShape: sdk.makeIdentity({ userId: sdk.primitives.text() }),
    identity: { userId: 'team' },
  },
  db: sdk.makeQueryDbVersion({ models: {} }),
  selections: {},
  scheduledContracts,
  onEvaluatedCommand: ({ scheduleCommand, command, identity }) =>
    command.commandName === 'setTeamAdmin' ||
    command.commandName === 'removeTeamMember'
      ? scheduleCommand(sendDigestV1, {
          key: 'digest',
          at:
            command.outcome.finalizedAt.getTime() +
            (command.commandName === 'setTeamAdmin' ? 0 : 600_000),
          payload: {
            recipientId: identity.userId,
            throughIndex: command.aggregateIndex,
          },
        })
      : Effect.void,
});
export const teamV3 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 3,
  actors: { member, teamDigest },
  external: { deliverDigest: deliverDigestV1 },
});
