import { describe, expect, it } from '@effect/vitest';
import type { IStandaloneAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { applySelectedResourcesTx } from '@zerospin/core/Node/applySelectedResourcesTx';
import { replayAggregateCommandTx } from '@zerospin/core/sessionExecution/replayAggregateCommandTx';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as Effect from 'effect/Effect';

import {
  pinnedMessageAddress,
  pinnedMessageSession,
} from './selection/pinnedMessageSession.ts';

describe('Standalone Aggregate Session replay', () => {
  it.effect(
    'replays deletion of a local message even if Users references a message with the same ID',
    () =>
      Effect.gen(function* () {
        const standalone: IStandaloneAggregateSessionDefinition<
          typeof pinnedMessageSession
        > = pinnedMessageSession;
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
              ...pinnedMessageAddress,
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
