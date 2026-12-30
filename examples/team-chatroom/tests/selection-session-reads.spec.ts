import { describe, expect, it } from '@effect/vitest';
import { evaluateAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/evaluateAggregateSessionCommandTx';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { replayAggregateCommandTx } from '@zerospin/core/sessionExecution/replayAggregateCommandTx';
import { makeStandaloneContractReads } from '@zerospin/core/StandaloneNode/makeStandaloneContractReads';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import type { ISystem } from '@zerospin/core/system/types';
import * as sdk from '@zerospin/sdk';
import { Effect, Exit } from 'effect';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the message relation in Team Chatroom’s Session. */
import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { messageAttachmentV1 } from '../src/zerospin/models/messageAttachmentV1.ts';
import { messageV1 } from '../src/zerospin/models/messageV1.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { organizationSession } from './selection/organizationSession.ts';
import { threadStatsV1 } from './selection/threadStatsV1.ts';
import { profileSystem } from './selectionFixtures.ts';

const aggregateId = 'red';
const claims = {
  aggregateId,
  identity: { userId: 'bob' },
  projection: {},
  identityBindings: {},
};

describe('Aggregate Session source bindings', () => {
  const saveAttachmentCount = sdk.makeContract({
    definition: sdk.defineAggregateContract('saveAttachmentCount'),
    version: 1,
    payload: {},
    models: {
      messageAttachment: { model: messageAttachmentV1, fields: ['messageId'] },
      message: { model: messageV1, fields: ['body'] },
    },
    operations: { save: threadStatsV1.operations.create },
    program: Effect.fn('saveAttachmentCount')(function* ({
      aggregateId,
      db,
      operations,
    }) {
      const attachments = yield* db.findMany(messageAttachmentV1, {
        with: { message: true },
      });
      yield* operations.save({
        resourceId: sdk.prefixId(threadStatsV1, aggregateId),
        attributes: {
          attachmentCount: attachments.filter(({ message }) => message !== null)
            .length,
        },
      });
    }),
  });
  const binding = {
    aggregateName: 'organization',
    aggregateVersion: 1,
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'thread',
  } as const;
  const definition = makeAggregateSessionDefinition<ISystem>()({
    ...binding,
    systemName: 'chatroom',
    identity: organizationSession.identity,
    models: { threadStats: threadStatsV1 },
    serviceModels: {
      messageAttachment: messageAttachmentV1,
      message: messageV1,
    },
    contracts: { saveAttachmentCount },
  });

  it.effect(
    'refuses joins between subscribed rows while staging and replaying a command',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(definition.models);
        const { managedRuntime } = makeConfig({ system: profileSystem });
        yield* Effect.addFinalizer(() => managedRuntime.disposeEffect);
        const sessionId = 'sesn_thread' as const;
        const staged = yield* makeTx('stage')(function* (tx) {
          return yield* Effect.exit(
            evaluateAggregateSessionCommandTx(tx, {
              initialized: {
                db,
                sessionDefinition: definition,
                aggregateId,
                sessionId,
                claims,
                encodedClaims: claims,
              },
              contractName: 'saveAttachmentCount',
              contract: saveAttachmentCount,
              payload: {},
            }),
          );
        })(db).pipe(Effect.provide(yield* managedRuntime.contextEffect));
        expect(Exit.findErrorOption(staged)).toMatchObject({
          value: { code: 'contract-program-failed' },
        });
        const inverses = yield* makeTx('replay')(function* (tx) {
          return yield* replayAggregateCommandTx({
            tx,
            definition,
            aggregateId,
            claims,
            stagedAt: new Date(0),
            command: {
              ...binding,
              aggregateId,
              sessionId,
              kind: 'actor',
              claims,
              commandName: 'saveAttachmentCount',
              contractVersion: 1,
              payload: '{}',
            },
          });
        })(db);
        expect(inverses).toBeNull();
        expect(db.select().from(threadStatsV1.drizzleSchema).all()).toEqual([]);
      }),
  );

  it.effect(
    'fences off subscribed relations in standalone contract reads',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(definition.models);
        const read = makeStandaloneContractReads({
          resources: db,
          sessionDefinition: definition,
        });
        const result = yield* Effect.exit(
          read(reader =>
            reader.findMany(messageAttachmentV1, { with: { message: true } }),
          ),
        );
        expect(Exit.findDefect(result)).toMatchObject({
          success: { code: 'contract-read-relation-out-of-scope' },
        });
      }),
  );
});
