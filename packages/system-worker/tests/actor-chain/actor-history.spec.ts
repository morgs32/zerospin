import { describe, expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeRpcEnvelope } from '@zerospin/logger';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.js';
import { actorVersionArchiveDbConfig } from '../../src/actorVersionHistory/actorVersionArchive.js';
import { AggregateActorStorage } from '../../src/AggregateActorChain/AggregateActorStorage.js';
import { aggregateActorArchive } from '../../src/AggregateActorExposedArchive/aggregateActorArchive.js';

const identity = { id: 'alice' };
const key = {
  systemId: 'test',
  aggregateName: 'team',
  aggregateId: 'red',
  actorName: 'member',
  identity,
};
const v1 = { ...key, aggregateVersion: 1, actorVersion: 1 };
const v2 = { ...key, aggregateVersion: 2, actorVersion: 1 };
const checkpoint = { caughtUpThrough: 3, dispositionChainHash: 'a'.repeat(64) };
const unexpectedArchive = () => Effect.die('Unexpected Archive call');
const resolution = {
  nodeId: 'node_a',
  pushIndex: 1,
  sessionName: 'member',
  claims: { identity, aggregateId: 'red' },
  outcome: {
    _tag: 'Failure',
    finalizedAt: new Date(100),
    failure: {
      _tag: 'ZerospinError',
      message: 'declined',
      code: 'denied',
      status: null,
      extra: null,
    },
  },
} as const;
const fourth = {
  aggregateIndex: 4,
  dispositionChainHash: 'b'.repeat(64),
  id: 'cmd_004',
  commandName: 'send',
  delta: { upserted: [], deleted: [] },
  commandResolution: resolution,
} as const;

const original = {
  actorName: key.actorName,
  actorVersion: 1,
  aggregateVersion: 1,
  aggregateIndex: 4,
  id: fourth.id,
  commandName: fourth.commandName,
  contractVersion: 1,
  payload: null,
  sessionId: 'sesn_original',
  sessionIndex: 2,
  outcome: {
    phase: 'execution',
    _tag: 'Failure',
    failure: resolution.outcome.failure,
    finalizedAt: new Date(100),
  },
} as const;
const provision = makeProvisionedInMemorySqljsDb({
  dbConfig: actorChainDbConfig,
});
const activate = async () => {};
const local = Effect.map(provision, db => ({
  db,
  chain: new AggregateActorStorage({
    db,
    key,
    activate,
    commitWithRecovery: effect => effect,
    getVersionArchive: unexpectedArchive,
    getCommandArchive: unexpectedArchive,
  }),
}));
const bob = { ...v1, identity: { id: 'bob' } };
const range = { sourceKey: v1, afterIndex: 3, throughIndex: 4, limit: 2 };

describe('AggregateActorStorage', () => {
  it.effect('isolates checkpoints across releases and identities', () =>
    Effect.gen(function* () {
      const { chain } = yield* local;
      yield* chain.initializeCheckpoint({ sourceKey: v1, checkpoint });
      yield* chain.initializeCheckpoint({
        sourceKey: v2,
        checkpoint: { ...checkpoint, caughtUpThrough: 9 },
      });
      const rejected = [
        {
          name: 'changed checkpoint',
          sourceKey: v2,
          code: 'actor-initial-checkpoint-conflict',
        },
        {
          name: 'other identity',
          sourceKey: bob,
          code: 'projection-history-source-mismatch',
        },
      ];
      for (const { name, sourceKey, code } of rejected) {
        const result = yield* Effect.exit(
          chain.initializeCheckpoint({ sourceKey, checkpoint }),
        );
        expect(Exit.findError(result), name).toMatchObject({
          success: { code },
        });
      }
      expect(chain.readHead(v1)).toMatchObject({
        initialIndex: 3,
        ownerIndex: 3,
        dispositionChainHash: checkpoint.dispositionChainHash,
      });
      expect(chain.readHead(v2)).toMatchObject({
        initialIndex: 9,
        ownerIndex: 9,
      });
    }),
  );

  it.effect(
    'rolls back rows and resolutions when the release head fails, then retains both streams',
    () =>
      Effect.gen(function* () {
        const { db, chain } = yield* local;
        yield* chain.initializeCheckpoint({ sourceKey: v1, checkpoint });
        const delivery = { sourceKey: v1, commands: [fourth] };
        db.run(
          sql`CREATE TRIGGER reject_head BEFORE UPDATE ON historyHeads BEGIN SELECT RAISE(ABORT, 'stop'); END`,
        );
        const result = yield* Effect.exit(
          chain.appendExposedCommands(delivery),
        );
        expect(Exit.findDefect(result)).toMatchObject({
          success: { cause: { message: 'stop' } },
        });
        db.run(sql`DROP TRIGGER reject_head`);
        expect(chain.readHead(v1)?.ownerIndex).toBe(3);
        yield* chain.appendExposedCommands(delivery);
        yield* chain.appendExposedCommands(delivery);
        yield* chain.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        expect((yield* chain.readPage({ limit: 1 })).commands).toEqual([
          { ...original, actorCommandIndex: 1 },
        ]);
        expect(chain.readHead(v1)).toMatchObject({
          ownerIndex: 4,
          dispositionChainHash: fourth.dispositionChainHash,
        });
        expect(yield* chain.readExposedCommands(range)).toEqual([fourth]);
      }),
  );

  const fifth = { ...fourth, aggregateIndex: 5, id: 'cmd_005' } as const;
  const contradictions = [
    {
      name: 'position gap',
      commands: [fifth],
      code: 'exposed-command-index-gap',
    },
    {
      name: 'repeated push',
      commands: [fourth, fifth],
      code: 'node-outcome-gap',
    },
    {
      name: 'changed Session within batch',
      commands: [
        fourth,
        {
          ...fifth,
          commandResolution: {
            ...resolution,
            pushIndex: 2,
            sessionName: 'other',
          },
        },
      ],
      code: 'node-recovery-caller-mismatch',
    },
  ];
  for (const { name, commands, code } of contradictions) {
    it.effect('rejects ' + name + ' without advancing the release head', () =>
      Effect.gen(function* () {
        const { chain } = yield* local;
        yield* chain.initializeCheckpoint({ sourceKey: v1, checkpoint });
        const result = yield* Effect.exit(
          chain.appendExposedCommands({ sourceKey: v1, commands }),
        );
        expect(Exit.findError(result)).toMatchObject({ success: { code } });
        expect(chain.readHead(v1)?.ownerIndex).toBe(3);
      }),
    );
  }

  it.effect(
    'resumes older Node results across two Archive ranges and eviction',
    () =>
      Effect.gen(function* () {
        const db = yield* provision;
        const provisionArchive = makeProvisionedInMemorySqljsDb({
          dbConfig: actorVersionArchiveDbConfig,
        });
        const first = aggregateActorArchive({
          db: yield* provisionArchive,
          key: { ...v1, firstAggregateIndex: 4 },
          activate,
        });
        const second = aggregateActorArchive({
          db: yield* provisionArchive,
          key: { ...v1, firstAggregateIndex: 68 },
          activate,
        });
        let interrupted = false;
        let lookups = 0;
        const reopen = () =>
          new AggregateActorStorage({
            db,
            key,
            activate,
            getCommandArchive: unexpectedArchive,
            commitWithRecovery: effect =>
              interrupted ? Effect.die('eviction') : effect,
            getVersionArchive: ({ key }) => {
              lookups++;
              const { firstAggregateIndex, ...sourceKey } = key;
              expect(sourceKey).toEqual(v1);
              expect([4, 68]).toContain(firstAggregateIndex);
              const archive = firstAggregateIndex === 4 ? first : second;
              return Effect.succeed({
                appendExposedCommands: input =>
                  Effect.runPromise(
                    makeRpcEnvelope(archive.appendExposedCommands(input)),
                  ),
                getPage: input =>
                  Effect.runPromise(makeRpcEnvelope(archive.getPage(input))),
              });
            },
          });
        const rows = Array.from({ length: 129 }, (_, i) => ({
          ...fourth,
          aggregateIndex: i + 4,
          id: `cmd_${String(i + 4).padStart(3, '0')}` as const,
          commandResolution:
            i === 0
              ? resolution
              : i === 64
                ? {
                    ...resolution,
                    pushIndex: 2,
                    outcome: {
                      _tag: 'Success' as const,
                      success: null,
                      finalizedAt: new Date(123),
                    },
                  }
                : null,
        }));
        const chain = reopen();
        yield* chain.initializeCheckpoint({ sourceKey: v1, checkpoint });
        yield* chain.initializeCheckpoint({ sourceKey: v2, checkpoint });
        const replay = {
          ...fourth,
          commandResolution: null,
          dispositionChainHash: 'c'.repeat(64),
        };
        yield* chain.appendExposedCommands({
          sourceKey: v2,
          commands: [replay],
        });
        yield* chain.appendExposedCommands({
          sourceKey: v1,
          commands: rows.slice(0, 64),
        });
        const next = rows[64]!;
        const invalid = [
          {
            name: 'changed Session',
            commandResolution: {
              ...resolution,
              pushIndex: 2,
              sessionName: 'other',
            },
            code: 'node-recovery-caller-mismatch',
          },
          {
            name: 'missed push',
            commandResolution: { ...resolution, pushIndex: 3 },
            code: 'node-outcome-gap',
          },
        ];
        for (const { name, commandResolution, code } of invalid) {
          const result = yield* Effect.exit(
            chain.appendExposedCommands({
              sourceKey: v1,
              commands: [{ ...next, commandResolution }],
            }),
          );
          expect(Exit.findError(result), name).toMatchObject({
            success: { code },
          });
          expect(lookups, name).toBe(0);
        }
        const delivery = { sourceKey: v1, commands: rows.slice(64, 128) };
        interrupted = true;
        const crash = yield* Effect.exit(chain.appendExposedCommands(delivery));
        expect(Exit.findDefect(crash)).toMatchObject({ success: 'eviction' });
        expect(chain.readHead(v1)).toMatchObject({
          ownerIndex: 67,
          archivedThrough: 3,
        });
        expect(
          (yield* first.getPage({
            afterAggregateIndex: 3,
            throughAggregateIndex: 67,
            limit: 64,
          })).commands,
        ).toEqual(rows.slice(0, 64));
        interrupted = false;
        const resumed = reopen();
        yield* resumed.appendExposedCommands(delivery);
        yield* resumed.appendExposedCommands({
          sourceKey: v1,
          commands: rows.slice(128),
        });
        expect(resumed.readHead(v1)?.archivedThrough).toBe(131);
        expect(
          yield* resumed.readExposedCommands({ ...range, sourceKey: v2 }),
        ).toEqual([replay]);
        const unauthorized = yield* Effect.exit(
          resumed.readExposedCommands({ ...range, sourceKey: bob }),
        );
        expect(Exit.findError(unauthorized)).toMatchObject({
          success: { code: 'projection-history-source-mismatch' },
        });
        yield* resumed.appendExposedCommands({
          sourceKey: v1,
          commands: [fourth],
        });
        const conflicts = [
          {
            name: 'archived push',
            command: { ...fourth, aggregateIndex: 133, id: 'cmd_133' as const },
            code: 'node-outcome-gap',
          },
          {
            name: 'archived ID reused',
            command: {
              ...fourth,
              aggregateIndex: 133,
              commandResolution: null,
            },
            code: 'exposed-command-conflict',
          },
          {
            name: 'resolution removed',
            command: { ...fourth, commandResolution: null },
            code: 'exposed-command-conflict',
          },
        ];
        for (const { name, command, code } of conflicts) {
          const result = yield* Effect.exit(
            resumed.appendExposedCommands({
              sourceKey: v1,
              commands: [command],
            }),
          );
          expect(Exit.findError(result), name).toMatchObject({
            success: { code },
          });
        }
        expect(
          yield* resumed.readExposedCommands({
            ...range,
            afterIndex: 66,
            throughIndex: 68,
          }),
        ).toEqual(rows.slice(63, 65));
        expect(
          yield* resumed.readExposedCommands({
            ...range,
            afterIndex: 130,
            throughIndex: 132,
          }),
        ).toEqual(rows.slice(127));
        const owner = {
          sourceKey: v1,
          nodeId: 'node_a',
          sessionName: 'member',
          throughIndex: 132,
        };
        expect(yield* resumed.getResolvedThrough(owner)).toBe(2);
        expect(
          yield* resumed.getResolvedThrough({ ...owner, throughIndex: 67 }),
        ).toBe(1);
        expect(
          yield* resumed.readResolutions({
            ...owner,
            afterPushIndex: 0,
            limit: 1,
          }),
        ).toEqual([fourth]);
        expect(
          yield* resumed.readResolutions({
            ...owner,
            afterPushIndex: 1,
            limit: 1,
          }),
        ).toEqual([next]);
        const denied = yield* Effect.exit(
          resumed.readResolutions({
            ...owner,
            sessionName: 'other',
            afterPushIndex: 0,
            limit: 1,
          }),
        );
        expect(Exit.findError(denied)).toMatchObject({
          success: { code: 'node-recovery-caller-mismatch' },
        });
        expect(
          yield* resumed.getCheckpoint({ sourceKey: v1, index: 4 }),
        ).toEqual({
          ownerIndex: 4,
          dispositionChainHash: fourth.dispositionChainHash,
        });
      }),
  );
});
