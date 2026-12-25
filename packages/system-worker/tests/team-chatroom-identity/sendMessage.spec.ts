import { makeMockAggregateSession } from '@zerospin/browser';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { stageAggregateSessionCommand } from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, it, onTestFinished } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../../tests/support/allowOnlyLocalSqliteWasm.ts';
import { authenticateAggregateClaims } from '../../src/AggregateApi/authenticate/authenticateAggregate/utils/authenticateAggregateClaims.ts';
import { aggregateSessionIdentity } from '../../src/sessionIdentity.ts';

import { memberTeamSession } from './memberTeamSession.ts';
import { moderatorTeamSession } from './moderatorTeamSession.ts';
import { stagedPayloads } from './stagedPayloads.ts';
import { teamV2 } from './teamV2.ts';

it.each([
  {
    definition: memberTeamSession,
    credentials: { token: 'alice-member' },
    senderUserId: 'user_alice',
  },
  {
    definition: moderatorTeamSession,
    credentials: { assertion: 'bob-moderator' },
    senderUserId: 'user_bob',
  },
] as const)(
  'stages a message as $senderUserId from the verified Actor response',
  async props => {
    const { definition, credentials, senderUserId } = props;
    allowOnlyLocalSqliteWasm();
    expect(makeAggregateSessionLock(definition).contracts.sendMessage).toEqual({
      commandName: 'sendMessage',
      version: 2,
      protectedKeys: ['senderUserId'],
    });
    const actor = teamV2.actors[definition.actorName];
    const verified = await Effect.runPromise(
      authenticateAggregateClaims({
        actor,
        request: { aggregateId: 'red', credentials },
      }),
    );
    const claims = Schema.decodeUnknownSync(definition.claimsSchema)(
      aggregateSessionIdentity(verified),
      {
        onExcessProperty: 'error',
      },
    );
    const session = makeMockAggregateSession({
      definition,
      aggregateId: 'red',
      identity: claims.identity,
      resources: {
        membership: [
          {
            id: `mem_${senderUserId}`,
            userId: senderUserId,
            modelName: 'membership',
            version: 1,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          },
        ],
      },
    });
    onTestFinished(() => session.dispose());
    await session.initialize();
    const initialized = session.store.getState().initialized;
    if (!initialized) expect.fail('Missing initialized Team projection');
    const { db } = initialized;
    const payload = {
      messageId: senderUserId === 'user_alice' ? 'msg_alice' : 'msg_bob',
      body: 'Hello Red',
      attachments: [{ assetId: 'note.txt' }],
    } as const;
    const commands = aggregateSessionRepoDbConfig.schema.commands;
    for (const value of [senderUserId, 'user_other', undefined]) {
      const supplied = { ...payload, senderUserId: value };
      const denied = stageAggregateSessionCommand({
        session,
        contractName: 'sendMessage',
        // @ts-expect-error Exercise untyped callers, including an explicit undefined.
        payload: supplied,
      });
      expect(denied).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-protected-payload-field' },
      });
    }
    expect(db.select().from(commands).all()).toEqual([]);
    expect(db.query.message.findMany().sync()).toEqual([]);
    const staged = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      payload,
    });
    expect(staged).toMatchObject({
      _tag: 'Success',
      success: { sessionIndex: 1, payload: { ...payload, senderUserId } },
    });
    expect(db.query.message.findMany().sync()).toMatchObject([
      { senderUserId, body: 'Hello Red' },
    ]);
    expect(db.query.messageAttachment.findMany().sync()).toMatchObject([
      { originalAssetId: 'note.txt', status: 'pending' },
    ]);
    const originals = db.select().from(commands).all();
    expect(originals).toHaveLength(1);
    const original = originals[0];
    if (!original) expect.fail('Missing staged command');
    expect(original.payload).toBe(stagedPayloads[senderUserId]);
    const submitted = JSON.parse(original.payload);
    expect(submitted).toMatchObject({
      senderUserId,
      messageId: payload.messageId,
    });
    const contract = definition.contracts.sendMessage;
    const otherUserId =
      senderUserId === 'user_alice' ? 'user_bob' : 'user_alice';
    const refused = await Effect.runPromise(
      Effect.flip(
        validateIdentityPayload({
          actor,
          contract,
          claims,
          payload: { ...submitted, senderUserId: otherUserId },
        }),
      ),
    );
    expect(refused.code).toBe('aggregate-session-command-identity-mismatch');
    await Effect.runPromise(
      validateIdentityPayload({ actor, contract, claims, payload: submitted }),
    );
    expect(JSON.stringify(originals)).not.toContain(
      Object.values(credentials)[0],
    );
  },
);
