import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';

import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.ts';
import { actorVersionArchiveDbConfig } from '../../src/actorVersionHistory/actorVersionArchive.ts';
import { AggregateActorChain } from '../../src/AggregateActorChain/AggregateActorChain.ts';
import { aggregateActorArchive } from '../../src/AggregateActorVersionArchive/aggregateActorArchive.ts';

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
const run = Effect.runPromise;

it('keeps the initial and current checkpoints of each release independent', async () => {
  const db = await run(
    makeProvisionedInMemorySqljsDb({ dbConfig: actorChainDbConfig }),
  );
  const chain = new AggregateActorChain({
    db,
    key,
    activate: async () => {},
    commitWithRecovery: effect => effect,
    getCommandArchive: unexpectedArchive,
    getVersionArchive: unexpectedArchive,
  });
  await run(chain.initializeCheckpoint({ sourceKey: v1, checkpoint }));
  await run(
    chain.initializeCheckpoint({
      sourceKey: v2,
      checkpoint: { ...checkpoint, caughtUpThrough: 9 },
    }),
  );
  expect(chain.readHead(v1)).toMatchObject({
    initialIndex: 3,
    ownerIndex: 3,
    dispositionChainHash: checkpoint.dispositionChainHash,
  });
  expect(chain.readHead(v2)).toMatchObject({ initialIndex: 9, ownerIndex: 9 });
  await expect(
    run(chain.initializeCheckpoint({ sourceKey: v2, checkpoint })),
  ).rejects.toMatchObject({ code: 'actor-initial-checkpoint-conflict' });
  await expect(
    run(
      chain.initializeCheckpoint({
        sourceKey: { ...v1, identity: { id: 'bob' } },
        checkpoint,
      }),
    ),
  ).rejects.toMatchObject({ code: 'projection-history-source-mismatch' });
});

const resolution = {
  nodeId: 'node_a',
  pushIndex: 1,
  sessionName: 'member',
  claims: { identity, aggregateId: 'red' },
  failure: {
    _tag: 'ZerospinError',
    message: 'declined',
    code: 'denied',
    status: null,
    extra: null,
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

it('commits consecutive selected rows, private resolutions and the release head atomically', async () => {
  const db = await run(
    makeProvisionedInMemorySqljsDb({ dbConfig: actorChainDbConfig }),
  );
  const chain = new AggregateActorChain({
    db,
    key,
    activate: async () => {},
    commitWithRecovery: effect => effect,
    getCommandArchive: unexpectedArchive,
    getVersionArchive: unexpectedArchive,
  });
  await run(chain.initializeCheckpoint({ sourceKey: v1, checkpoint }));
  const fifth = { ...fourth, id: 'cmd_005', aggregateIndex: 5 } as const;
  await expect(
    run(
      chain.appendExposedCommands({ sourceKey: v1, commands: [fourth, fifth] }),
    ),
  ).rejects.toMatchObject({ code: 'node-outcome-gap' });
  expect(chain.readHead(v1)?.ownerIndex).toBe(3);
  await expect(
    run(chain.appendExposedCommands({ sourceKey: v1, commands: [fifth] })),
  ).rejects.toMatchObject({ code: 'exposed-command-index-gap' });
  await run(chain.appendExposedCommands({ sourceKey: v1, commands: [fourth] }));
  await run(chain.appendExposedCommands({ sourceKey: v1, commands: [fourth] }));
  await expect(
    run(
      chain.appendExposedCommands({
        sourceKey: v1,
        commands: [{ ...fourth, commandResolution: null }],
      }),
    ),
  ).rejects.toMatchObject({ code: 'exposed-command-conflict' });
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
      failure: resolution.failure,
      finalizedAt: new Date(100),
    },
  } as const;
  await run(chain.appendOriginalCommand({ sourceKey: key, command: original }));
  expect((await run(chain.readPage({ limit: 1 }))).commands).toEqual([
    { ...original, actorCommandIndex: 1 },
  ]);
  expect(chain.readHead(v1)).toMatchObject({
    ownerIndex: 4,
    dispositionChainHash: fourth.dispositionChainHash,
  });
  expect(
    await run(
      chain.readExposedCommands({
        sourceKey: v1,
        afterIndex: 3,
        throughIndex: 4,
        limit: 2,
      }),
    ),
  ).toEqual([fourth]);
});

it('retries an acknowledged Archive range after interruption and resumes older Node results independently', async () => {
  const db = await run(
    makeProvisionedInMemorySqljsDb({ dbConfig: actorChainDbConfig }),
  );
  const archiveDb = await run(
    makeProvisionedInMemorySqljsDb({ dbConfig: actorVersionArchiveDbConfig }),
  );
  const activate = async () => {};
  const archiveKey = { ...v1, firstAggregateIndex: 4 };
  const archive = aggregateActorArchive({
    db: archiveDb,
    key: archiveKey,
    activate,
  });
  let interrupted = false;
  const reopen = () =>
    new AggregateActorChain({
      db,
      key,
      activate,
      getCommandArchive: unexpectedArchive,
      commitWithRecovery: effect =>
        interrupted ? Effect.die('eviction') : effect,
      getVersionArchive: ({ key }) => {
        expect(key).toEqual(archiveKey);
        return Effect.succeed({
          appendExposedCommands: input =>
            run(makeRpcEnvelope(archive.appendExposedCommands(input))),
          getPage: input => run(makeRpcEnvelope(archive.getPage(input))),
        });
      },
    });
  const chain = reopen();
  await run(chain.initializeCheckpoint({ sourceKey: v1, checkpoint }));
  const rows = Array.from({ length: 64 }, (_, i) => ({
    ...fourth,
    aggregateIndex: i + 4,
    id: `cmd_${String(i + 4).padStart(3, '0')}` as const,
    commandResolution: i === 0 ? resolution : null,
  }));
  await run(chain.appendExposedCommands({ sourceKey: v1, commands: rows }));
  const next = {
    ...fourth,
    aggregateIndex: 68,
    id: 'cmd_068',
    commandResolution: { ...resolution, pushIndex: 2, failure: null },
  } as const;
  interrupted = true;
  await expect(
    run(chain.appendExposedCommands({ sourceKey: v1, commands: [next] })),
  ).rejects.toBeDefined();
  expect(chain.readHead(v1)?.ownerIndex).toBe(67);
  interrupted = false;
  const resumed = reopen();
  await run(resumed.appendExposedCommands({ sourceKey: v1, commands: [next] }));
  expect(resumed.readHead(v1)?.archivedThrough).toBe(67);
  await expect(
    run(
      resumed.appendExposedCommands({
        sourceKey: v1,
        commands: [{ ...fourth, aggregateIndex: 69, id: 'cmd_069' }],
      }),
    ),
  ).rejects.toMatchObject({ code: 'node-outcome-gap' });
  await expect(
    run(
      resumed.appendExposedCommands({
        sourceKey: v1,
        commands: [{ ...fourth, aggregateIndex: 69, commandResolution: null }],
      }),
    ),
  ).rejects.toMatchObject({ code: 'exposed-command-conflict' });
  await run(
    resumed.appendExposedCommands({ sourceKey: v1, commands: [fourth] }),
  );
  await expect(
    run(
      resumed.appendExposedCommands({
        sourceKey: v1,
        commands: [{ ...fourth, commandResolution: null }],
      }),
    ),
  ).rejects.toMatchObject({ code: 'exposed-command-conflict' });
  expect(
    await run(
      resumed.readExposedCommands({
        sourceKey: v1,
        afterIndex: 66,
        throughIndex: 68,
        limit: 2,
      }),
    ),
  ).toEqual([rows.at(-1), next]);
  const owner = {
    sourceKey: v1,
    nodeId: 'node_a',
    sessionName: 'member',
    throughIndex: 68,
  };
  expect(await run(resumed.getResolvedThrough(owner))).toBe(2);
  expect(
    await run(resumed.getResolvedThrough({ ...owner, throughIndex: 67 })),
  ).toBe(1);
  expect(
    await run(
      resumed.readResolutions({ ...owner, afterPushIndex: 0, limit: 1 }),
    ),
  ).toEqual([fourth]);
  await expect(
    run(
      resumed.readResolutions({
        ...owner,
        sessionName: 'other',
        afterPushIndex: 0,
        limit: 1,
      }),
    ),
  ).rejects.toMatchObject({ code: 'node-recovery-caller-mismatch' });
  expect(await run(resumed.getCheckpoint({ sourceKey: v1, index: 4 }))).toEqual(
    { ownerIndex: 4, dispositionChainHash: fourth.dispositionChainHash },
  );
});
