import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSessionDefinition } from '@zerospin/browser';
import type { IStandaloneAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { applySelectedResourcesTx } from '@zerospin/core/Node/applySelectedResourcesTx';
import { replayAggregateCommandTx } from '@zerospin/core/sessionExecution/replayAggregateCommandTx';
import type { ISystem } from '@zerospin/core/system/types';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { organizationSession } from './selection/organizationSession.ts';

describe('Standalone Aggregate Session replay', () => {
  it.effect(
    'replays deletion of a local message even if Users references a message with the same ID',
    () =>
      Effect.gen(function* () {
        const { message } = organizationSession.models;
        const profile = sdk.makeModel({
          definition: sdk.defineModel({ name: 'profile', abbreviation: 'pro' }),
          version: 1,
          attributes: {
            userId: sdk.modelRef({
              model: sdk.defineModel({ name: 'user', abbreviation: 'usr' }),
              relation: 'user',
              inverse: 'profiles',
            }),
            pinnedId: sdk.modelRef({
              model: sdk.defineModel({ name: 'message', abbreviation: 'msg' }),
              relation: 'pinned',
              inverse: 'pins',
            }),
          },
          indexes: [],
        });
        const removeMessage = sdk.makeContract({
          definition: sdk.defineAggregateContract('removeMessage'),
          version: 1,
          payload: {},
          operations: { remove: message.operations.delete },
          program: Effect.fn('removeMessage')(function* (props) {
            const { operations } = props;
            yield* operations.remove({ resourceId: 'msg_one' });
          }),
        });
        const address = {
          aggregateName: 'organization',
          aggregateVersion: 1,
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'organization',
        } as const;
        const definition = makeAggregateSessionDefinition<ISystem>()({
          ...address,
          systemName: 'chatroom',
          identity: organizationSession.identity,
          models: { message },
          serviceModels: { profile },
          contracts: { removeMessage },
        });
        const standalone: IStandaloneAggregateSessionDefinition<
          typeof definition
        > = definition;
        const db = yield* openHarnessDb(makeResourceDbConfig(standalone));
        const aggregateId = 'acme';
        const claims = {
          aggregateId,
          identity: { userId: 'jo' },
          projection: {},
          identityBindings: {},
        };
        const stamp = {
          version: 1,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
        yield* makeTx('installAndReplay')(function* (tx) {
          yield* applySelectedResourcesTx({
            tx,
            sessionDefinition: standalone,
            delta: {
              deleted: [],
              upserted: [
                {
                  ...stamp,
                  modelName: 'message',
                  id: 'msg_one',
                  senderUserId: 'jo',
                  body: 'Hello',
                },
                {
                  ...stamp,
                  modelName: 'profile',
                  id: 'pro_jo',
                  pinnedId: 'msg_one',
                  userId: 'usr_jo',
                },
              ],
            },
          });
          yield* replayAggregateCommandTx({
            tx,
            definition: standalone,
            standalone: true,
            aggregateId,
            claims,
            stagedAt: new Date(1),
            command: {
              ...address,
              aggregateId,
              claims,
              kind: 'actor',
              sessionId: 'sesn_jo',
              commandName: 'removeMessage',
              contractVersion: 1,
              payload: '{}',
            },
          });
        })(db);
        expect(db.query.message.findMany().sync()).toEqual([]);
        expect(db.query.profile.findMany().sync()).toMatchObject([
          { id: 'pro_jo', pinnedId: 'msg_one' },
        ]);
      }),
  );
});
