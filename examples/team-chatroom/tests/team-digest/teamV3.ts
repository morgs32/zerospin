import { upgradeActor, upgradeAggregate } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

// oxlint-disable-next-line eslint/no-restricted-imports -- Load this example's predecessor in the fixture owner Worker.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

import { deliverDigestV1 } from './deliverDigestV1.ts';
import { sendDigestV1 } from './sendDigestV1.ts';

export const scheduledContracts = { sendDigest: sendDigestV1 };
export const readAdminChange = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ userId: Schema.String, admin: Schema.Boolean }),
  ),
);

const member = upgradeActor({
  from: teamV2.actors.member,
  version: 3,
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
    if (userId !== 'user_bob' && recipientId !== 'user_bob') return Effect.void;
    return scheduleCommand(sendDigestV1, {
      key,
      at:
        command.outcome.finalizedAt.getTime() +
        (userId === 'user_bob' ? 1000 : 600_000),
      payload: {
        recipientId,
        throughIndex: command.aggregateIndex,
        flavor: 'incumbent',
      },
    });
  },
});

export const teamV3 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 3,
  actors: { member },
  scheduledContracts,
  external: { deliverDigest: deliverDigestV1 },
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
          at: command.outcome.finalizedAt.getTime() + 1000,
          payload: {
            recipientId: 'team',
            throughIndex: command.aggregateIndex,
            flavor: 'incumbent',
          },
        })
      : Effect.void;
  },
});
