import { assert, describe, expect, it } from '@effect/vitest';
import { resolveActorAdmission } from '@zerospin/core/actor/resolveActorAdmission';
import {
  makeSystem,
  makeSystemSpec,
  upgradeActor,
  upgradeAggregate,
} from '@zerospin/sdk/server';
import { Effect, Exit } from 'effect';

/* oxlint-disable eslint/no-restricted-imports -- Check the Chain's grant decisions against Team Chatroom's releases. */
import { resolveAdmissionGrant } from '../../../packages/system-worker/src/ownerOperations/admissionGrant.ts';
import { findReplayContractVersion } from '../../../packages/system-worker/src/ownerOperations/findReplayContractVersion.ts';
import { system } from '../src/zerospin/system.ts';
/* oxlint-enable eslint/no-restricted-imports */

describe('Team member grants', () => {
  it.effect(
    'replays a deprecated sendMessage until the member grant is removed',
    () =>
      Effect.gen(function* () {
        const { releases } = system.aggregates.team;
        const member = releases[2].actors.member;
        const memberV3 = upgradeActor({
          from: member,
          deprecated: {
            contracts: { sendMessage: member.contracts.sendMessage },
          },
        });
        const teamV3 = upgradeAggregate({
          rebuildFrom: releases[2],
          version: 3,
          actors: { member: memberV3 },
        });
        const teamV4 = upgradeAggregate({
          rebuildFrom: teamV3,
          version: 4,
          actors: {
            member: upgradeActor({
              from: memberV3,
              deprecated: { contracts: { sendMessage: null } },
            }),
          },
        });
        const systemSpec = makeSystemSpec({
          system: makeSystem({
            ...system,
            aggregates: {
              ...system.aggregates,
              team: { releases: { ...releases, 3: teamV3, 4: teamV4 } },
            },
          }),
        });
        const send = {
          kind: 'actor',
          origin: 'direct',
          aggregateName: 'team',
          aggregateId: 'red',
          actorName: 'member',
          claims: { identity: { userId: 'alice' }, claims: {} },
          commandName: 'sendMessage',
          contractVersion: 2,
          payload: JSON.stringify({
            messageId: 'msg_hello',
            senderUserId: 'alice',
            body: 'Hello',
            attachments: [],
          }),
        } as const;
        const command = { ...send, aggregateVersion: 3, actorVersion: 3 };
        const denied = { value: { code: 'command-admission-grant-invalid' } };
        const chain = yield* Effect.exit(
          resolveAdmissionGrant({ systemSpec, command }),
        );
        const native = yield* Effect.exit(
          resolveActorAdmission({ release: teamV3, command }),
        );
        expect(Exit.findErrorOption(chain)).toMatchObject(denied);
        expect(Exit.findErrorOption(native)).toMatchObject(denied);

        const admitted = {
          ...send,
          aggregateVersion: 2,
          actorVersion: 2,
          id: 'cmd_hello',
          aggregateIndex: 1,
          actorAccess: { _tag: 'Authorized', access: {} },
          outcome: { _tag: 'Success', success: null, finalizedAt: new Date(1) },
        } as const;
        const { team } = systemSpec.aggregates;
        assert(team?.releases[3] && team.releases[4]);
        expect(
          findReplayContractVersion(team, team.releases[3], admitted),
        ).toBe(2);
        expect(teamV4.actors.system.contracts.sendMessage).toBe(
          member.contracts.sendMessage,
        );
        expect(
          findReplayContractVersion(team, team.releases[4], admitted),
        ).toBeNull();
      }),
  );
});
