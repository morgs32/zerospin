import { assert, describe, expect, it } from '@effect/vitest';
import { resolveActorAdmission } from '@zerospin/core/actor/resolveActorAdmission';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import { Effect, Exit } from 'effect';

/* oxlint-disable eslint/no-restricted-imports -- Check the Chain's grant decisions against Team Chatroom's releases. */
import { resolveAdmissionGrant } from '../../../packages/system-worker/src/ownerOperations/admissionGrant.ts';
import { findReplayContractVersion } from '../../../packages/system-worker/src/ownerOperations/findReplayContractVersion.ts';
import { teamV1 } from '../src/zerospin/teamV1.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
import { userV1 } from '../src/zerospin/userV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { teamV3 } from './grants/teamV3.ts';
import { teamV4 } from './grants/teamV4.ts';

describe('Team member grants', () => {
  it.effect(
    'withdraws the member grant immediately and replays until the Team release ends support',
    () =>
      Effect.gen(function* () {
        const systemSpec = makeSystemSpec({
          system: makeSystem({
            name: 'team-chatroom',
            services: { users: { releases: { 1: usersV1 } } },
            aggregates: {
              team: {
                scheduleDispatcher: 2,
                releases: { 1: teamV1, 2: teamV2, 3: teamV3, 4: teamV4 },
              },
              user: { releases: { 1: userV1 } },
            },
          }),
        });
        const send = {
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
        const predecessor = { ...send, aggregateVersion: 2, actorVersion: 2 };
        expect(
          yield* resolveAdmissionGrant({ systemSpec, command: predecessor }),
        ).toMatchObject({
          identityBindings: { senderUserId: 'userId' },
        });
        expect(
          yield* resolveActorAdmission({
            release: teamV2,
            command: predecessor,
          }),
        ).toMatchObject({ contract: { version: 2 } });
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
          ...predecessor,
          id: 'cmd_hello',
          aggregateIndex: 1,
          actorAccess: { _tag: 'Authorized', access: {} },
          outcome: { _tag: 'Success', success: null, finalizedAt: new Date(1) },
        } as const;
        const { team } = systemSpec.aggregates;
        assert(team?.releases[2] && team.releases[3] && team.releases[4]);
        expect(team.actorVersions.member?.[3]).toMatchObject({
          identityBindings: {
            sendMessage: { identityBindings: { senderUserId: 'userId' } },
          },
        });
        expect(
          findReplayContractVersion(team, team.releases[3], admitted),
        ).toBe(2);
        expect(team.releases[2].deprecatedContracts).toBeUndefined();
        expect(team.releases[3].deprecatedContracts).toEqual(['sendMessage']);
        expect(team.releases[4].deprecatedContracts).toBeUndefined();
        expect(team.releases[4].endSupport).toEqual(['sendMessage']);
        expect(
          findReplayContractVersion(team, team.releases[4], admitted),
        ).toBeNull();
      }),
  );
});
