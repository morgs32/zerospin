import { describe, expect, it } from '@effect/vitest';
import { ServiceHistoryCommandSchema } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeRpcEnvelope } from '@zerospin/logger';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

import { actorCommandArchive } from '../../src/actorCommandHistory/actorCommandArchive.js';
import { actorCommandHistoryDbConfig } from '../../src/actorCommandHistory/actorCommandHistoryDbConfig.js';
import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.js';
import { makeRepoAlarms } from '../../src/makeDORepo/makeRepoAlarms.js';
import { serviceActorChainName } from '../../src/ServiceActorChain/serviceActorChainName.js';
import { ServiceActorStorage } from '../../src/ServiceActorChain/ServiceActorStorage.js';

const key = {
  systemId: 's',
  serviceName: 'mail',
  actorName: 'member',
  identity: { id: 'alice' },
};

const original = {
  id: 'cmd_mail_001' as const,
  serviceIndex: 3,
  serviceVersion: 1,
  actorName: key.actorName,
  actorVersion: 1,
  sessionId: null,
  sessionIndex: null,
  commandName: 'send',
  contractVersion: 1,
  payload: null,
  outcome: {
    phase: 'execution' as const,
    _tag: 'Success' as const,
    success: null,
    finalizedAt: new Date(100),
  },
};

describe('Private command history', () => {
  it.effect(
    'recovers a sparse original after rollback at private Archive rollover',
    () =>
      Effect.gen(function* () {
        const provision = makeProvisionedInMemorySqljsDb({
          dbConfig: actorCommandHistoryDbConfig,
        });
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: actorChainDbConfig,
        });
        const common = {
          key,
          activate: async () => {},
          keySchema: serviceActorChainName.keyCodec,
          commandSchema: ServiceHistoryCommandSchema,
        };
        const archives = new Map([
          [
            1,
            actorCommandArchive({
              ...common,
              db: yield* provision,
              firstActorCommandIndex: 1,
            }),
          ],
          [
            257,
            actorCommandArchive({
              ...common,
              db: yield* provision,
              firstActorCommandIndex: 257,
            }),
          ],
        ]);
        const armedAt: number[] = [];
        const { commitWithRecovery } = makeRepoAlarms(
          {
            getAlarm: async () => null,
            setAlarm: async () => {
              armedAt.push(history.readTip());
            },
            deleteAlarm: async () => {},
          },
          () => {},
        );
        let loseReply = false;
        const open = () =>
          new ServiceActorStorage({
            key,
            activate: common.activate,
            db,
            commitWithRecovery,
            getVersionArchive: () =>
              Effect.die('Direct commands must not need versioned history'),
            getCommandArchive: ({ key }) => {
              const archive = archives.get(key.firstActorCommandIndex)!;
              return Effect.succeed({
                append: async input => {
                  const reply = await Effect.runPromise(
                    makeRpcEnvelope(archive.append(input)),
                  );
                  if (loseReply) {
                    throw new Error('Archive committed before disconnect');
                  }
                  return reply;
                },
                readPage: input =>
                  Effect.runPromise(makeRpcEnvelope(archive.readPage(input))),
              });
            },
          });
        let history = open();
        yield* history.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        expect(armedAt).toEqual([0]);
        const privateFields = [
          { claims: { identity: key.identity } },
          { nodeId: 'phone' },
          { pushIndex: 1 },
        ];
        for (const extra of privateFields) {
          const invalid = yield* Effect.exit(
            history.appendOriginalCommand({
              sourceKey: key,
              command: { ...original, ...extra },
            }),
          );
          expect(
            invalid._tag === 'Failure' && Cause.squash(invalid.cause),
          ).toMatchObject({ code: 'actor-command-invalid' });
        }
        expect(history.readTip()).toBe(1);
        for (let i = 2; i <= 356; i++) {
          yield* history.appendOriginalCommand({
            sourceKey: key,
            command: {
              ...original,
              id: `cmd_mail_${String(i).padStart(3, '0')}`,
              serviceIndex: i * 3,
              serviceVersion: 2,
            },
          });
        }
        const last = {
          sourceKey: key,
          command: {
            ...original,
            id: 'cmd_mail_357' as const,
            serviceIndex: 1071,
            serviceVersion: 2,
          },
        };
        // The Archive can commit before its caller learns about the append.
        loseReply = true;
        expect(
          yield* Effect.flip(history.appendOriginalCommand(last)),
        ).toMatchObject({ code: 'actor-archive-transport-failed' });
        expect(history.readTip()).toBe(356);
        loseReply = false;
        // A retry can still fail locally after Archive acknowledgement.
        db.run(
          sql`CREATE TRIGGER reject_append AFTER INSERT ON commands BEGIN SELECT RAISE(ABORT, 'stop'); END`,
        );
        const failed = yield* Effect.exit(history.appendOriginalCommand(last));
        expect(
          failed._tag === 'Failure' && Cause.pretty(failed.cause),
        ).toContain('insert into "commands"');
        db.run(sql`DROP TRIGGER reject_append`);
        history = open();
        expect(history.readTip()).toBe(356);
        yield* history.appendOriginalCommand(last);
        expect(armedAt.slice(-2)).toEqual([356, 356]);
        history = open();
        yield* history.appendOriginalCommand(last);
        yield* history.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        const conflict = yield* Effect.exit(
          history.appendOriginalCommand({
            sourceKey: key,
            command: { ...original, payload: 'changed' },
          }),
        );
        expect(
          conflict._tag === 'Failure' && Cause.squash(conflict.cause),
        ).toMatchObject({ code: 'actor-command-conflict' });
        expect(history.readTip()).toBe(357);
        const page = yield* history.readPage({
          beforeActorCommandIndex: 259,
          limit: 3,
        });
        expect(page.hasOlder).toBe(true);
        expect(
          page.commands.map(row => [row.actorCommandIndex, row.serviceIndex]),
        ).toEqual([
          [258, 774],
          [257, 771],
          [256, 768],
        ]);
        expect(
          yield* history.readPage({ beforeActorCommandIndex: 2, limit: 1 }),
        ).toEqual({
          commands: [{ ...original, actorCommandIndex: 1 }],
          hasOlder: false,
        });
      }),
  );

  it.effect(
    'accepts either publication order without replacing an original with a replay',
    () =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: actorChainDbConfig,
        });
        const unused = () => Effect.die('Unexpected Archive call');
        const chain = new ServiceActorStorage({
          db,
          key,
          activate: async () => {},
          commitWithRecovery: tx => tx,
          getCommandArchive: unused,
          getVersionArchive: unused,
        });
        const v1 = { ...key, serviceVersion: 1, actorVersion: 1 };
        const v2 = { ...v1, serviceVersion: 2 };
        const checkpoint = {
          caughtUpThrough: 2,
          dispositionChainHash: 'a'.repeat(64),
        };
        const replay = {
          id: original.id,
          commandName: original.commandName,
          serviceIndex: 3,
          dispositionChainHash: 'b'.repeat(64),
          delta: { upserted: [], deleted: [] },
          commandResolution: null,
        };
        yield* chain.initializeCheckpoint({ sourceKey: v2, checkpoint });
        yield* chain.appendExposedCommands({
          sourceKey: v2,
          commands: [replay],
        });
        expect(chain.readTip()).toBe(0);
        yield* chain.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        yield* chain.initializeCheckpoint({ sourceKey: v1, checkpoint });
        const addressed = {
          ...replay,
          dispositionChainHash: 'c'.repeat(64),
          delta: { upserted: [], deleted: [{ modelName: 'message', id: '1' }] },
        };
        yield* chain.appendExposedCommands({
          sourceKey: v1,
          commands: [addressed],
        });
        const range = { afterIndex: 2, throughIndex: 3, limit: 1 };
        expect(
          yield* chain.readExposedCommands({ ...range, sourceKey: v1 }),
        ).toEqual([addressed]);
        expect(
          yield* chain.readExposedCommands({ ...range, sourceKey: v2 }),
        ).toEqual([replay]);
        expect((yield* chain.readPage({ limit: 2 })).commands).toEqual([
          { ...original, actorCommandIndex: 1 },
        ]);
      }),
  );
});
