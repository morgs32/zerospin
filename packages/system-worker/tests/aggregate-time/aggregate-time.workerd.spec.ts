import type { DirectAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { readPage as readAggregatePage } from '@zerospin/owner-release-worker/AggregateVersionRepo/readPage';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { replayRepoStartup } from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, type DurableObject } from 'cloudflare:workers';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, assert, beforeEach, expect, vi } from 'vitest';

import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateChainNameUtils } from '../../src/AggregateChain/aggregateChainName.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import type { IAdmittedAggregateCommand } from '../../src/AggregateChain/types.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { decodeAggregateEvaluatedCommandRow } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import type { IAggregateVersionRepo } from '../../src/AggregateVersionRepo/types.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import {
  importBranchPage,
  readBranchImport,
} from '../../src/resourceBranch/importBranchPage.ts';
import type { IResourceBranchCursor } from '../../src/resourceBranch/resourceBranch.ts';
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { evaluationClock } from '../command-evaluation-clock/evaluationClock.ts';
import { testIn } from '../workerdProject.ts';

import { accountV2 } from './accountV2.ts';
import {
  type HostedHistoryTestRepo,
  withFixtureHostedHistoryRoute,
} from './hostedHistoryTestRepo.ts';
import { codecCounts } from './observeCodecV1.ts';
import { evaluation } from './observeTimeV2.ts';
import config, { system } from './system.ts';

const testSystem = testIn('aggregate-time');
const testV2 = testIn('aggregate-time-v2');
const testV3 = testIn('aggregate-time-v3');
const testV6 = testIn('aggregate-time-v6');

const localRepo = (aggregateId: string, version: number) =>
  env.AGGREGATE_VERSION_REPO.getByName(
    `avr_${getInstanceSystemId()}/${aggregateId}/account/${version}`,
  );

const chainName = (aggregateId: string) =>
  `ac_${getInstanceSystemId()}/${aggregateId}/account`;

interface IAggregateTimeFixtureChain extends DurableObject {
  stageAggregateTimePrefix(
    command: typeof DirectAggregateCommandSchema.Type,
  ): Promise<IAdmittedAggregateCommand['id']>;
  enrollAggregateTimeReleases(): Promise<void>;
  setAggregateTimeHistoryEnrollment(
    aggregateVersion: number,
    predecessor: number,
    through: number,
  ): Promise<void>;
}

declare global {
  namespace Cloudflare {
    interface Env {
      AGGREGATE_TIME_SYSTEM?: {
        selectAggregateTimeSpec(spec: ISystemSpec): Promise<void>;
      };
      AGGREGATE_TIME_V1_HISTORY: Env['AGGREGATE_VERSION_CHAIN'];
      AGGREGATE_TIME_V7_HISTORY: DurableObjectNamespace<HostedHistoryTestRepo>;
      AGGREGATE_TIME_RESTORE_REPO: Env['AGGREGATE_VERSION_REPO'];
      AGGREGATE_TIME_CHAIN: DurableObjectNamespace<IAggregateTimeFixtureChain>;
    }
  }
}

const account = system.aggregates.account;
const accountReleases = account.releases;

function aggregateKey(aggregateId: string, aggregateVersion: number) {
  return {
    systemId: getInstanceSystemId(),
    aggregateId,
    aggregateName: 'account',
    aggregateVersion,
  };
}

const aggregateHistory = (id: string, version: number) =>
  Effect.runPromise(
    getAggregateVersionChain({ key: aggregateKey(id, version) }),
  );

const localV2History = (id: string) =>
  env.AGGREGATE_VERSION_CHAIN.getByName(
    Effect.runSync(
      aggregateVersionChainNameUtils.makeName(aggregateKey(id, 2)),
    ),
  );

const aggregateRepo = (id: string, version: number) =>
  Effect.runPromise(
    getAggregateVersionRepo({ key: aggregateKey(id, version) }),
  );

async function repoRows(
  repo: Pick<IAggregateVersionRepo, 'getRepoTableRows'>,
  tableName: string,
) {
  const { result } = await repo.getRepoTableRows({ tableName });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  return result.success.rows;
}

async function selectFixtureSpec(spec: ISystemSpec) {
  const remote = env.AGGREGATE_TIME_SYSTEM;
  if (remote !== undefined) {
    await remote.selectAggregateTimeSpec(spec);
    return;
  }
  env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
  configureServingSystemSpec(
    JSON.stringify({ spec, ownerReleases: listPinnedOwnerReleases() }),
  );
}

async function registerSystem(spec = makeSystemSpec({ system })) {
  const { result } = await env.SYSTEM_REPO.getByName(
    'system',
  ).registerSystemSpec({ spec });
  if (result._tag === 'Failure') throw new Error(JSON.stringify(result));
}

async function acceptAccountReleases(
  ...versions: (keyof typeof accountReleases)[]
) {
  const spec = makeSystemSpec({
    system: {
      ...system,
      aggregates: {
        account: {
          ...account,
          releases: Object.fromEntries(
            versions.map(version => [version, accountReleases[version]]),
          ),
        },
      },
    },
  });
  await selectFixtureSpec(spec);
  // Retain the full executable snapshot while the root serves the selected view.
  await registerSystem();
  await registerSystem(spec);
}

beforeEach(() => {
  evaluation.times.length = 0;
});

afterEach(async () => {
  await reset();
  if (
    env.AGGREGATE_TIME_SYSTEM !== undefined ||
    !('ZEROSPIN_OWNER_RELEASE' in env)
  ) {
    await selectFixtureSpec(makeSystemSpec({ system }));
  }
});

const success = { _tag: 'Success' };
const refusal = {
  _tag: 'Failure',
  failure: { code: 'extension-refused' },
};
const unsupported = {
  _tag: 'Failure',
  failure: { code: 'aggregate-contract-unsupported' },
};
const accountInput = {
  origin: 'direct',
  aggregateName: 'account',
  aggregateVersion: 1,
  contractVersion: 1,
  payload: '{}',
} as const;

const reservationInput = {
  ...accountInput,
  actorName: 'reservationManager',
  actorVersion: 1,
  claims: { identity: { userId: 'manager' }, claims: {} },
  commandName: 'reserveBatch',
} as const;

testSystem(
  'preserves one ordinary Aggregate Actor command across original recovery and release history',
  async () => {
    // Drive original delivery and replay explicitly so the Chain alarm cannot
    // acknowledge the first VersionRepo reply on behalf of this fixture.
    using _alarm = vi
      .spyOn(AggregateChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    await acceptAccountReleases(1, 2);
    const aggregateId = 'acc_actor_trace';
    const source = env.AGGREGATE_CHAIN.getByName(
      Effect.runSync(
        aggregateChainNameUtils.makeName({
          systemId: getInstanceSystemId(),
          aggregateId,
          aggregateName: 'account',
        }),
      ),
    );
    const originalRepo = await aggregateRepo(aggregateId, 1);
    const receivingRepo = await aggregateRepo(aggregateId, 2);
    const originalHistory = await aggregateHistory(aggregateId, 1);
    const receivingHistory = await aggregateHistory(aggregateId, 2);
    await Effect.runPromise(
      readRpcEnvelope(await receivingRepo.awaitStartup()),
    );
    expect((await receivingRepo.readPage(null)).result).toMatchObject({
      success: { rows: [], checkpoint: { caughtUpThrough: 0 } },
    });

    const command = { ...reservationInput, aggregateId };
    const { id, aggregateIndex } = await Effect.runPromise(
      readRpcEnvelope(await source.admitDirectCommand({ command })),
    );
    const position = { aggregateIndex };
    const pending = { ...command, id, aggregateIndex: 1, outcome: null };
    expect(aggregateIndex).toBe(1);
    const admitted = await Effect.runPromise(
      readRpcEnvelope(await source.getAggregateCommand(position)),
    );
    expect(admitted).toEqual(pending);
    assert(admitted);

    // The fixture loses the addressed VersionRepo's reply after its commit.
    expect((await source.executeCommand(position)).result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'outbox-delivery-unavailable',
        message: 'Lost the original Aggregate execution reply',
      },
    });
    const head = await repoRows(originalRepo, 'materializationHead');
    const [committed] = await Effect.runPromise(
      readRpcEnvelope(await originalRepo.deliverCommands([admitted])),
    );
    assert(committed?.origin === 'direct');
    expect(head).toMatchObject([
      { aggregateIndex, dispositionChainHash: committed.dispositionChainHash },
    ]);
    const actorAccess = {
      _tag: 'Authorized',
      access: { managerId: 'manager' },
    };
    expect(committed).toMatchObject({
      ...pending,
      outcome: {
        _tag: 'Success',
        success: null,
        finalizedAt: expect.any(Date),
      },
    });
    expect(committed).toHaveProperty('claims', command.claims);
    expect(committed.actorAccess).toEqual(actorAccess);
    expect(committed.operations).toHaveLength(65);
    expect((await source.getAggregateCommand(position)).result).toEqual({
      _tag: 'Success',
      success: pending,
    });
    const exactOriginal = { _tag: 'Success', success: committed };
    await expect
      .poll(async () => (await source.executeCommand(position)).result, {
        timeout: 5_000,
      })
      .toEqual(exactOriginal);
    await Effect.runPromise(
      readRpcEnvelope(await originalRepo.catchupCommands(aggregateIndex)),
    );
    expect(
      (await originalHistory.getEvaluatedCommand(position)).result,
    ).toEqual(exactOriginal);

    await runInDurableObject(source, chain =>
      Effect.runPromise(chain.replayCommandsFanout.drain(aggregateIndex)),
    );
    const replayed = await Effect.runPromise(
      readRpcEnvelope(await receivingRepo.readEvaluatedCommand(position)),
    );
    assert(replayed.origin === 'direct');
    expect(replayed).toMatchObject({
      ...pending,
      outcome: {
        _tag: 'Failure',
        failure: { code: 'aggregate-guard-failed' },
        finalizedAt: committed.outcome.finalizedAt,
      },
      operations: [],
    });
    expect(replayed).toHaveProperty('claims', command.claims);
    expect(replayed.actorAccess).toEqual(actorAccess);
    expect(replayed.dispositionChainHash).not.toBe(
      committed.dispositionChainHash,
    );
    const exactReplay = { _tag: 'Success', success: replayed };
    expect(
      (await receivingHistory.getEvaluatedCommand(position)).result,
    ).toEqual(exactReplay);

    await acceptAccountReleases(1, 2, 3, 7);
    await Effect.runPromise(
      readRpcEnvelope(await source.enrollAggregateReleases()),
    );
    expect(await repoRows(source, 'replaySubscribers')).toContainEqual(
      expect.objectContaining({
        aggregateVersion: 3,
        initializationThroughIndex: aggregateIndex,
      }),
    );
    const rebuiltRepo = await aggregateRepo(aggregateId, 3);
    await Effect.runPromise(readRpcEnvelope(await rebuiltRepo.awaitStartup()));
    const rebuilt = await Effect.runPromise(
      readRpcEnvelope(await rebuiltRepo.readEvaluatedCommand(position)),
    );
    assert(rebuilt.origin === 'direct');
    expect(rebuilt).toMatchObject({
      ...pending,
      outcome: {
        ...unsupported,
        finalizedAt: committed.outcome.finalizedAt,
      },
      operations: [],
    });
    expect(rebuilt).toHaveProperty('claims', command.claims);
    expect(rebuilt.actorAccess).toEqual(actorAccess);
    const branchedRepo = await aggregateRepo(aggregateId, 7);
    await Effect.runPromise(readRpcEnvelope(await branchedRepo.awaitStartup()));
    const branchHistory = await aggregateHistory(aggregateId, 7);
    expect((await branchHistory.getEvaluatedCommand(position)).result).toEqual(
      exactReplay,
    );
    const branchPage = (await branchedRepo.readPage(null)).result;
    expect(branchPage).toEqual((await receivingRepo.readPage(null)).result);
    expect(branchPage).toMatchObject({
      success: {
        rows: [],
        checkpoint: {
          caughtUpThrough: aggregateIndex,
          dispositionChainHash: replayed.dispositionChainHash,
        },
      },
    });

    // A separate namespace opens the same V1 key with empty fixture storage.
    // Startup reconstructs its resources from the published model operations.
    const restored = env.AGGREGATE_TIME_RESTORE_REPO.getByName(
      Effect.runSync(
        aggregateVersionRepoNameUtils.makeName(aggregateKey(aggregateId, 1)),
      ),
    );
    await Effect.runPromise(readRpcEnvelope(await restored.awaitStartup()));
    expect((await restored.readEvaluatedCommand(position)).result).toEqual(
      exactOriginal,
    );
    const resources = await repoRows(originalRepo, 'reservation');
    expect(resources).toHaveLength(65);
    expect(await repoRows(restored, 'reservation')).toEqual(resources);
    expect((await source.executeCommand(position)).result).toEqual(
      exactOriginal,
    );
  },
);

testSystem(
  'initializes simultaneous branches at independent checkpoints and rebuilds at enrollment',
  async () => {
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(chainName('acc_branch'));
    const command = {
      ...reservationInput,
      aggregateId: 'acc_branch',
    };
    const first = await source.admitDirectCommand({ command });
    expect(first.result).toMatchObject({ success: { aggregateIndex: 1 } });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const predecessor = await aggregateHistory('acc_branch', 1);
    const parent = await aggregateRepo('acc_branch', 1);
    async function readResourcePages(repo: typeof parent) {
      const { result: page } = await repo.readPage(null, 0);
      if (page._tag === 'Failure') throw new Error(JSON.stringify(page));
      const { lastIndex, modelName, resourceId } = page.success.rows.at(-1)!;
      const { result: tail } = await repo.readPage(
        { lastIndex, modelName, resourceId },
        0,
      );
      if (tail._tag === 'Failure') throw new Error(JSON.stringify(tail));
      return {
        first: page.success.rows,
        last: tail.success.rows,
        firstCheckpoint: page.success.checkpoint,
        through: tail.success.checkpoint?.caughtUpThrough,
      };
    }
    const resources = await readResourcePages(parent);
    expect(resources.first).toHaveLength(64);
    expect(resources.last).toHaveLength(1);
    expect(resources.firstCheckpoint).toBeNull();
    expect(resources.through).toBe(1);
    // Drive branch recovery after V2 publishes command 2 so V7 inherits both commands.
    using alarm = vi
      .spyOn(AggregateChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    await acceptAccountReleases(1, 2, 3, 7);
    expect((await source.enrollAggregateReleases()).result._tag).toBe(
      'Success',
    );
    const child = await aggregateRepo('acc_branch', 2);
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    expect(await readResourcePages(child)).toEqual(resources);
    expect(await readResourcePages(parent)).toEqual(resources);
    expect(
      (await source.prepareAggregatePredecessor({ aggregateVersion: 3 }))
        .result,
    ).toMatchObject({
      success: { aggregateVersion: 2, aggregateIndex: 1 },
    });

    const refused = await source.admitDirectCommand({
      command: { ...command, aggregateVersion: 2, actorVersion: 2 },
    });
    expect(refused.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'command-admission-grant-invalid' },
    });
    const second = await source.admitDirectCommand({
      command: {
        ...accountInput,
        aggregateId: command.aggregateId,
        commandName: 'observeTime',
      },
    });
    expect(second.result).toMatchObject({ success: { aggregateIndex: 2 } });
    const rebuild = await aggregateRepo('acc_branch', 3);
    expect((await rebuild.awaitStartup()).result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    // The extra admission cannot extend either the acknowledged branch or the frozen rebuild.
    for (const aggregateVersion of [2, 3]) {
      const page = { aggregateVersion, afterIndex: 0, maxIndex: 1 };
      expect(
        (await source.readPredecessorHistoryPage(page)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { lastIndex: 1, rows: [{ aggregateIndex: 1 }] },
      });
      expect(
        (await source.readPredecessorHistoryPage({ ...page, maxIndex: 2 }))
          .result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-branch-history-page-out-of-range' },
      });
    }
    const history = await aggregateHistory('acc_branch', 2);
    // Replay to the warm subscribers while the shared alarm still holds V7's import.
    await runInDurableObject(source, chain =>
      Effect.runPromise(chain.replayCommandsFanout.drain(2)),
    );
    await expect
      .poll(
        async () =>
          (await history.getEvaluatedCommand({ aggregateIndex: 2 })).result,
      )
      .toMatchObject({
        success: { commandName: 'observeTime', outcome: success },
      });
    const materialized = await readResourcePages(child);
    expect(materialized).toEqual({
      ...resources,
      last: [
        ...resources.last,
        {
          deleted: false,
          lastIndex: 2,
          modelName: 'clockObservation',
          resourceId: 'obs_latest',
          resource: expect.any(String),
        },
      ],
      through: 2,
    });
    expect(
      (await history.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toEqual(
      (await predecessor.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    );
    const rebuilt = await aggregateHistory('acc_branch', 3);
    expect(
      (await rebuilt.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toMatchObject({
      success: {
        commandName: 'reserveBatch',
        outcome: unsupported,
        operations: [],
      },
    });
    alarm.mockRestore();
    await source.onAlarm();
    // The system runner routes through V7 to V2's own suffix and V1's inherited prefix.
    const nested = await aggregateRepo('acc_branch', 7);
    expect((await nested.awaitStartup()).result._tag).toBe('Success');
    expect(await readResourcePages(nested)).toEqual(materialized);
    const subscribers = await repoRows(source, 'replaySubscribers');
    for (const [aggregateVersion, initializationThroughIndex] of [
      [2, 1],
      [3, 1],
      [7, 2],
    ]) {
      expect(subscribers).toContainEqual(
        expect.objectContaining({
          aggregateVersion,
          initializationThroughIndex,
        }),
      );
    }
    const nestedHistory = await aggregateHistory('acc_branch', 7);
    for (const afterIndex of [0, 1]) {
      const request = { afterIndex, maxIndex: 2 };
      expect(
        (await nestedHistory.getEvaluatedCommandPage(request)).result,
      ).toEqual((await history.getEvaluatedCommandPage(request)).result);
    }
    const fresh = await source.executeDirectCommand({
      command: {
        ...accountInput,
        aggregateId: command.aggregateId,
        commandName: 'observeTime',
        aggregateVersion: 2,
        contractVersion: 2,
      },
    });
    expect(fresh.result).toMatchObject({ success });

    // The same grant is still active on V1 after V2 withdraws it.
    const later = await source.admitDirectCommand({ command });
    expect(later.result).toMatchObject({ success: { aggregateIndex: 4 } });
  },
);

testV2(
  'recovers interrupted branch publication with an empty predecessor and a retained replay suffix',
  async () => {
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(chainName('acc_pending'));
    const predecessor = await aggregateHistory('acc_pending', 1);
    const childHistory = localV2History('acc_pending');
    const child = localRepo('acc_pending', 2);
    const input = {
      ...reservationInput,
      aggregateId: 'acc_pending',
    };
    const fixtureChain = env.AGGREGATE_TIME_CHAIN.getByName(
      chainName('acc_pending'),
    );
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    const admittedId = await fixtureChain.stageAggregateTimePrefix(input);
    await acceptAccountReleases(1, 2);
    await evictDurableObject(fixtureChain);
    await fixtureChain.enrollAggregateTimeReleases();
    expect(await repoRows(source, 'commandProgress')).toMatchObject([
      {
        admittedThroughIndex: 1,
        finalizedThroughIndex: 0,
        compactedThroughIndex: 0,
      },
    ]);
    const page = (
      await source.readAggregateBranchPage({
        aggregateVersion: 2,
        cursor: null,
      })
    ).result;
    if (page._tag === 'Failure' || page.success.checkpoint === null) {
      expect.fail(JSON.stringify(page));
    }
    expect(page.success).toEqual({
      rows: [],
      checkpoint: genesis,
    });
    using activation = vi
      .spyOn(AggregateVersionRepo.prototype, 'onRepoStartup')
      .mockReturnValueOnce(Effect.void);
    using replayStartup = vi
      .spyOn(AggregateVersionRepo.prototype, replayRepoStartup)
      .mockReturnValueOnce(Effect.void);
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(child, ({ db, schema }) =>
      importBranchPage(
        db,
        accountV2.models,
        null,
        page.success,
        schema.materializationHead.aggregateIndex,
      ),
    );
    activation.mockRestore();
    replayStartup.mockRestore();
    // V1 publishes the admitted suffix while V2 still holds the compaction floor.
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() => repoRows(source, 'replaySubscribers'))
      .toMatchObject([
        { aggregateVersion: 1, acknowledgedAggregateIndex: 1 },
        {
          aggregateVersion: 2,
          pendingBranchFloor: 0,
          acknowledgedAggregateIndex: 0,
        },
      ]);
    expect(await repoRows(source, 'commands')).toMatchObject([
      { aggregateIndex: 1 },
    ]);
    expect(
      (await childHistory.initializeBranchHistory(page.success.checkpoint))
        .result._tag,
    ).toBe('Success');
    const ack = { aggregateVersion: 2, caughtUpThrough: 0 };
    expect((await source.acknowledgeAggregateBranch(ack)).result._tag).toBe(
      'Success',
    );
    // Lose the acknowledgement after AggregateChain commits it and before V2 records it.
    await evictDurableObject(child);
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    const original = (
      await predecessor.getEvaluatedCommand({ aggregateIndex: 1 })
    ).result;
    expect(original).toMatchObject({
      _tag: 'Success',
      success: { id: admittedId, outcome: success },
    });
    using subscriber = await child.replayCommandsFanoutSubscriber(
      aggregateKey('acc_pending', 2),
    );
    expect((await subscriber.catchup(1)).result._tag).toBe('Success');
    await source.onAlarm();
    expect(
      (await childHistory.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toMatchObject({
      success: {
        id: admittedId,
        outcome: {
          _tag: 'Failure',
          failure: { code: 'aggregate-guard-failed' },
        },
        operations: [],
      },
    });
    expect((await source.acknowledgeAggregateBranch(ack)).result._tag).toBe(
      'Success',
    );
    expect(await repoRows(source, 'replaySubscribers')).toMatchObject([
      { aggregateVersion: 1, acknowledgedAggregateIndex: 1 },
      {
        aggregateVersion: 2,
        pendingBranchFloor: null,
        acknowledgedAggregateIndex: 1,
      },
    ]);
    expect(await repoRows(source, 'commands')).toEqual([]);
  },
);

testSystem(
  'finishes an original addressed to a release waiting for its predecessor prefix',
  async () => {
    // Exercise the explicit original wait before any background delivery.
    using _alarm = vi
      .spyOn(AggregateChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(chainName('acc_drain'));
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    const command = {
      ...accountInput,
      aggregateId: 'acc_drain',
      commandName: 'observeTime',
    };
    await runInDurableObject(source, async ({ db }, { storage }) => {
      db.transaction(tx =>
        config.managedRuntime.runSync(appendAggregateCommand(tx, command)),
      );
      await storage.deleteAlarm();
    });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const second = await runInDurableObject(
      source,
      async ({ db }, { storage }) => {
        const admitted = db.transaction(tx =>
          config.managedRuntime.runSync(
            appendAggregateCommand(tx, {
              ...command,
              aggregateVersion: 2,
              contractVersion: 2,
            }),
          ),
        );
        await storage.deleteAlarm();
        return admitted;
      },
    );
    const pages: number[] = [];
    const readPage = AggregateChain.prototype.readAggregateBranchPage;
    using _mark = vi
      .spyOn(AggregateChain.prototype, 'readAggregateBranchPage')
      .mockImplementation(async function (this: AggregateChain, props) {
        const page = await readPage.call(this, props);
        if (
          page.result._tag === 'Success' &&
          page.result.success.checkpoint !== null
        ) {
          const command = await this.getAggregateCommand({ aggregateIndex: 2 });
          expect(command.result).toMatchObject({
            success: { id: second.id, outcome: null },
          });
          pages.push(page.result.success.checkpoint.caughtUpThrough);
        }
        return page;
      });
    await acceptAccountReleases(1, 2);
    await evictDurableObject(source);
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    expect(pages).toEqual([1]);
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      success: {
        id: second.id,
        aggregateVersion: 2,
        outcome: {
          _tag: 'Success',
          finalizedAt: expect.any(Date),
        },
      },
    });
  },
);

testV3(
  'applies a server extension after shared writes and rolls both back on refusal',
  async () => {
    await registerSystem();
    const repo = localRepo('acc_extension', 3);
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(
      repo,
      async ({ db, key, repoAlarms }, { storage }) => {
        const counter = () =>
          storage.sql.exec('SELECT id, value FROM counter').toArray();
        const original = {
          commitWithRecovery: repoAlarms.commitWithRecovery,
          aggregateRelease: accountReleases[3],
          key,
          mode: 'original' as const,
        };
        const command: IAdmittedAggregateCommand = {
          id: 'cmd_extension_success',
          commandName: 'createCounter',
          contractVersion: 1,
          payload: JSON.stringify({ id: 'ctr_good', fail: false }),
          aggregateId: 'acc_extension',
          aggregateName: 'account',
          aggregateVersion: 3,
          aggregateIndex: 1,
          origin: 'direct',
          outcome: null,
        };
        const applied = await config.managedRuntime.runPromise(
          materializeCommandTx(db, { ...original, row: command }),
        );
        expect(applied?.outcome._tag).toBe('Success');
        const committed = counter();
        expect(committed).toEqual([{ id: 'ctr_good', value: 2 }]);

        const refused = await config.managedRuntime.runPromise(
          materializeCommandTx(db, {
            ...original,
            row: {
              ...command,
              id: 'cmd_extension_failure',
              aggregateIndex: 2,
              payload: JSON.stringify({ id: 'ctr_bad', fail: true }),
            },
          }),
        );
        expect(refused).toMatchObject({
          outcome: refusal,
          operations: [],
        });
        expect(counter()).toEqual(committed);
      },
    );
  },
);

const extensionReplays = [
  { from: 3, to: 4, fail: false, original: success, replay: success, value: 2 },
  { from: 5, to: 4, fail: false, original: success, replay: success, value: 1 },
  { from: 3, to: 5, fail: true, original: refusal, replay: success, value: 1 },
  { from: 3, to: 6, fail: true, original: refusal, replay: success, value: 11 },
  {
    from: 3,
    to: 6,
    fail: false,
    original: success,
    replay: refusal,
    value: null,
  },
] as const;

for (const { from, to, fail, original, replay, value } of extensionReplays) {
  testIn(`aggregate-time-v${to}`)(
    `replays createCounter V${from} ${original._tag} in V${to} with ${replay._tag} and no dispatch`,
    async () => {
      await registerSystem();
      const aggregateId = 'acc_replay';
      const source = env.AGGREGATE_CHAIN.getByName(chainName(aggregateId));
      const command = {
        ...accountInput,
        aggregateId,
        aggregateVersion: from,
        commandName: 'createCounter',
        payload: JSON.stringify({ id: 'ctr_good', fail }),
      };
      const { result: admission } = await source.admitDirectCommand({
        command,
      });
      if (admission._tag === 'Failure') expect.fail(JSON.stringify(admission));
      const { id, aggregateIndex } = admission.success;
      expect(aggregateIndex).toBe(1);
      const originalEvaluation = (
        await source.executeCommand({ aggregateIndex })
      ).result;
      expect(originalEvaluation).toMatchObject({
        _tag: 'Success',
        success: { ...command, id, outcome: original },
      });
      expect(
        (await source.getAggregateCommand({ aggregateIndex })).result,
      ).toMatchObject({
        success: { ...command, id, outcome: original },
      });

      const repo = localRepo(aggregateId, to);
      expect((await repo.catchupCommands(aggregateIndex)).result._tag).toBe(
        'Success',
      );
      const { result } = await repo.readEvaluatedCommand({ aggregateIndex });
      if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
      expect(result.success).toMatchObject({
        ...command,
        id,
        outcome: replay,
      });
      const operations = result.success.operations.map(
        operation => operation.operationName,
      );
      expect(operations).not.toContain('external');
      expect(operations).not.toContain('command');
      expect((await source.executeCommand({ aggregateIndex })).result).toEqual(
        originalEvaluation,
      );
      expect(
        await runInDurableObject(repo, (_, { storage }) =>
          storage.sql.exec('SELECT id, value FROM counter').toArray(),
        ),
      ).toEqual(value === null ? [] : [{ id: 'ctr_good', value }]);
    },
    // Each fixture starts a system and catches up a separate release in Workerd.
    15_000,
  );
}

testV6('decodes source JSON once during server materialization', async () => {
  await registerSystem();
  codecCounts.encodes = 0;
  codecCounts.decodes = 0;
  const repo = localRepo('acc_codec', 6);
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await runInDurableObject(repo, async instance => {
    const retained = await config.managedRuntime.runPromise(
      materializeCommandTx(instance.db, {
        commitWithRecovery: instance.repoAlarms.commitWithRecovery,
        row: {
          id: 'cmd_codec_server',
          commandName: 'observeCodec',
          contractVersion: 1,
          payload: JSON.stringify({ content: JSON.stringify('value') }),
          aggregateId: 'acc_codec',
          aggregateName: 'account',
          aggregateVersion: 6,
          aggregateIndex: 1,
          origin: 'direct',
          outcome: null,
        },
        aggregateRelease: accountReleases[6],
        key: instance.key,
        mode: 'original',
      }),
    );
    expect(retained?.outcome._tag).toBe('Success');
  });
  expect(codecCounts).toEqual({ encodes: 0, decodes: 1 });
});

const clockInput = {
  ...accountInput,
  commandName: 'observeTime',
  aggregateIndex: 1,
  aggregateId: 'acc_time',
} as const;
const fresh = { mode: 'original' } as const;
const replayInput = { mode: 'replay', retainedCommand: null } as const;
testV2.each([
  [{ aggregateId: 'acc_other' }, 'aggregate-command-owner-mismatch', fresh],
  [{ aggregateName: 'other' }, 'aggregate-command-owner-mismatch', fresh],
  [{ aggregateVersion: 1 }, 'aggregate-original-version-mismatch', fresh],
  [{ aggregateVersion: 1 }, 'aggregate-replay-command-pending', replayInput],
  [{ aggregateIndex: 0 }, 'aggregate-execution-gap', fresh],
  [{ aggregateIndex: 1.5 }, 'aggregate-execution-gap', fresh],
  [{ aggregateIndex: 2 }, 'aggregate-execution-gap', fresh],
  [{ contractVersion: 0 }, 'aggregate-admitted-input-invalid', fresh],
  [{ actorVersion: 1 }, 'aggregate-admitted-input-invalid', fresh],
  [
    {
      origin: 'continuation',
      sourceIndex: 1,
      operationIndex: 0,
    },
    'aggregate-admitted-input-invalid',
    fresh,
  ],
] as const)(
  'rejects Aggregate materialization with %j (%s)',
  async (changed, code, input) => {
    await registerSystem();
    const repo = localRepo('acc_time', 2);
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(repo, async ({ db, schema, key, repoAlarms }) => {
      const read = () => ({
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.aggregateVersionChainOutbox).all(),
        reservations: db
          .select()
          .from(accountV2.models.reservation.drizzleSchema)
          .all(),
      });
      const before = read();
      const exit = await config.managedRuntime.runPromise(
        materializeCommandTx(db, {
          ...input,
          key,
          commitWithRecovery: repoAlarms.commitWithRecovery,
          aggregateRelease: accountV2,
          row: {
            ...clockInput,
            id: 'cmd_time',
            contractVersion: 2,
            aggregateVersion: 2,
            outcome: null,
            ...changed,
          },
        }).pipe(Effect.exit),
      );
      expect(Exit.findError(exit)).toMatchObject({ success: { code } });
      expect(evaluation.times).toEqual([]);
      expect(read()).toEqual(before);
    });
  },
);

testV2.each(['original', 'replay'] as const)(
  'freezes Aggregate adapters, guards and programs at finalizedAt during %s evaluation',
  async mode => {
    await registerSystem();
    const repo = localRepo('acc_time', 2);
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    const command: IAdmittedAggregateCommand = {
      ...clockInput,
      id: 'cmd_time',
      aggregateVersion: mode === 'original' ? 2 : 1,
      contractVersion: mode === 'original' ? 2 : 1,
      outcome:
        mode === 'replay'
          ? {
              finalizedAt: new Date(1_000),
              _tag: 'Success',
              success: 1_000,
            }
          : null,
    };
    const wallTime = mode === 'original' ? 1_000 : 90_000;
    const evaluated = await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        Clock.clockWith(liveClock =>
          Effect.gen(function* () {
            const retained = yield* materializeCommandTx(instance.db, {
              commitWithRecovery: instance.repoAlarms.commitWithRecovery,
              row: command,
              aggregateRelease: accountReleases[2],
              key: instance.key,
              ...(mode === 'original' ? fresh : replayInput),
            });
            return {
              command: retained,
              liveTime: yield* Clock.currentTimeMillis,
            };
          }).pipe(
            Effect.provideService(
              Clock.Clock,
              evaluationClock(liveClock, wallTime, 90_000),
            ),
          ),
        ),
      ),
    );
    expect(evaluation.times).toEqual([
      ...(mode === 'replay' ? [{ phase: 'adapter', millis: 1_000 }] : []),
      { phase: 'guard', millis: 1_000 },
      { phase: 'program', millis: 1_000 },
    ]);
    expect(evaluated.command).toMatchObject({
      ...command,
      outcome: {
        _tag: 'Success',
        success: 1_000,
        finalizedAt: new Date(1_000),
      },
      operations: [
        {
          operationIndex: 0,
          operationName: 'create',
          modelName: 'clockObservation',
          modelVersion: 1,
          resourceId: 'obs_latest',
          body: JSON.stringify({ attributes: { time: 1_000 } }),
        },
      ],
    });
    expect(evaluated.liveTime).toBe(90_000);
    expect(
      await runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).all(),
        outbox: db
          .select()
          .from(schema.aggregateVersionChainOutbox)
          .all()
          .map(row =>
            Effect.runSync(
              aggregateVersionRepoDbConfig.tables.aggregateVersionChainOutbox
                .decodeRow(row)
                .pipe(Effect.flatMap(decodeAggregateEvaluatedCommandRow)),
            ),
          ),
      })),
    ).toMatchObject({
      head: [
        {
          aggregateIndex: 1,
          dispositionChainHash: evaluated.command?.dispositionChainHash,
        },
      ],
      outbox: [evaluated.command],
    });
  },
);

const genesis = {
  caughtUpThrough: 0,
  dispositionChainHash: genesisDispositionChainHash(),
};

function readPublication(child: DurableObjectStub<AggregateVersionChain>) {
  return runInDurableObject(child, ({ db, schema }: AggregateVersionChain) => ({
    branch: db.select().from(schema.branchPoint).all(),
    head: db.select().from(schema.historyHead).all(),
    archives: db.select().from(schema.archives).all(),
  }));
}

testV2.each([
  [{ unexpected: true }, 'aggregate-branch-checkpoint-invalid'],
  [{ caughtUpThrough: -1 }, 'aggregate-branch-checkpoint-invalid'],
  [{ caughtUpThrough: 0.5 }, 'aggregate-branch-checkpoint-invalid'],
  [{ dispositionChainHash: 'invalid' }, 'aggregate-branch-checkpoint-invalid'],
  [
    { dispositionChainHash: 'f'.repeat(64) },
    'aggregate-branch-checkpoint-mismatch',
  ],
] as const)(
  'refuses an invalid initial checkpoint %j',
  async (changed, code) => {
    await acceptAccountReleases(1, 2);
    const child = localV2History('acc_inherit');
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    const before = await readPublication(child);
    const checkpoint = { ...genesis, ...changed };
    expect(
      (await child.initializeBranchHistory(checkpoint)).result,
    ).toMatchObject({ failure: { code } });
    expect(await readPublication(child)).toEqual(before);
  },
);

testV2.each([{ caughtUpThrough: 1 }, { dispositionChainHash: 'f'.repeat(64) }])(
  'refuses to replace a published checkpoint with %j',
  async changed => {
    await acceptAccountReleases(1, 2);
    const child = localV2History('acc_inherit');
    expect((await child.initializeBranchHistory(genesis)).result._tag).toBe(
      'Success',
    );
    const before = await readPublication(child);
    expect(
      (await child.initializeBranchHistory({ ...genesis, ...changed })).result,
    ).toMatchObject({
      failure: { code: 'aggregate-branch-checkpoint-mismatch' },
    });
    expect(await readPublication(child)).toEqual(before);
  },
);

testV2(
  'publishes the inclusive Aggregate checkpoint at 500 and reads both history branches after eviction',
  async () => {
    await acceptAccountReleases(1, 2, 7);
    const aggregateId = 'acc_inherit';
    const predecessor = env.AGGREGATE_TIME_V1_HISTORY.getByName(
      Effect.runSync(
        aggregateVersionChainNameUtils.makeName(aggregateKey(aggregateId, 1)),
      ),
    );
    const child = localV2History(aggregateId);
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    const branchIndex = 500;
    let dispositionChainHash = genesisDispositionChainHash();
    const predecessorCommands = Array.from(
      { length: branchIndex + 1 },
      (_, offset) => {
        const aggregateIndex = offset + 1;
        const id = `cmd_inherit_${aggregateIndex}` as const;
        const outcome = {
          _tag: 'Success' as const,
          success: aggregateIndex,
          finalizedAt: new Date(1234),
        };
        dispositionChainHash = advanceDispositionChainHash({
          previousDispositionChainHash: dispositionChainHash,
          aggregateIndex,
          commandId: id,
          outcome,
        });
        return {
          ...accountInput,
          id,
          aggregateId,
          aggregateIndex,
          commandName: 'observeTime',
          dispositionChainHash,
          outcome,
          operations: [],
        } as const;
      },
    );
    const inherited = predecessorCommands[branchIndex - 1]!;
    const predecessorSuffix = predecessorCommands[branchIndex]!;
    const localSuffix = {
      ...predecessorSuffix,
      outcome: { ...predecessorSuffix.outcome, success: 'V2 local evaluation' },
    };
    const checkpoint = {
      caughtUpThrough: inherited.aggregateIndex,
      dispositionChainHash: inherited.dispositionChainHash,
    };
    const before = await readPublication(child);
    expect(
      (await child.appendEvaluatedCommands({ commands: [localSuffix] })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-branch-history-uninitialized' },
    });
    expect(await readPublication(child)).toEqual(before);
    expect(
      (await child.initializeBranchHistory(checkpoint)).result,
    ).toMatchObject({
      failure: {
        code: 'aggregate-predecessor-history-missing',
        extra: { retryable: true },
      },
    });
    expect(await readPublication(child)).toEqual(before);
    for (let offset = 0; offset < predecessorCommands.length; offset += 64) {
      expect(
        (
          await predecessor.appendEvaluatedCommands({
            commands: predecessorCommands.slice(offset, offset + 64),
          })
        ).result._tag,
      ).toBe('Success');
    }
    expect(
      (
        await child.initializeBranchHistory({
          ...checkpoint,
          dispositionChainHash: genesisDispositionChainHash(),
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-branch-checkpoint-mismatch' },
    });
    expect(await readPublication(child)).toEqual(before);
    expect((await child.initializeBranchHistory(checkpoint)).result._tag).toBe(
      'Success',
    );
    await evictDurableObject(child);
    expect((await child.initializeBranchHistory(checkpoint)).result._tag).toBe(
      'Success',
    );
    expect(
      (await child.appendEvaluatedCommands({ commands: [localSuffix] })).result,
    ).toMatchObject({ _tag: 'Success' });
    using actor = await child.actorVersionRepoFanout;
    const inheritedPage = {
      _tag: 'Success',
      success: { rows: [inherited], lastIndex: branchIndex + 1 },
    };
    const suffixPage = {
      _tag: 'Success',
      success: { rows: [localSuffix], lastIndex: branchIndex + 1 },
    };
    expect(
      (await actor.getPage({ afterIndex: branchIndex - 1 })).result,
    ).toEqual(inheritedPage);
    expect((await actor.getPage({ afterIndex: branchIndex })).result).toEqual(
      suffixPage,
    );
    expect(
      (await child.getEvaluatedCommandPage({ afterIndex: branchIndex - 1 }))
        .result,
    ).toEqual(inheritedPage);
    expect(
      (await child.getEvaluatedCommandPage({ afterIndex: branchIndex })).result,
    ).toEqual(suffixPage);
    expect(
      (await child.getEvaluatedCommand({ aggregateIndex: branchIndex })).result,
    ).toEqual({ _tag: 'Success', success: inherited });
    expect(
      (
        await predecessor.getEvaluatedCommand({
          aggregateIndex: branchIndex + 1,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: predecessorSuffix });
    expect((await readPublication(child)).archives).toEqual([
      { firstAggregateIndex: branchIndex + 1 },
    ]);

    const nested = env.AGGREGATE_TIME_V7_HISTORY.getByName(
      Effect.runSync(
        aggregateVersionChainNameUtils.makeName(aggregateKey(aggregateId, 7)),
      ),
    );
    expect(
      (
        await nested.initializeBranchHistory({
          caughtUpThrough: localSuffix.aggregateIndex,
          dispositionChainHash: localSuffix.dispositionChainHash,
        })
      ).result,
    ).toMatchObject({ _tag: 'Success' });
    expect(
      (await nested.getEvaluatedCommandPage({ afterIndex: branchIndex - 1 }))
        .result,
    ).toEqual(inheritedPage);
    expect(
      (await nested.getEvaluatedCommandPage({ afterIndex: branchIndex }))
        .result,
    ).toEqual(suffixPage);

    // Exercise hosted transport with fixture-provided enrollment. Reject a
    // clipped range on each hop before allowing the real recursive read.
    const source = env.AGGREGATE_TIME_CHAIN.getByName(chainName(aggregateId));
    const readPage = AggregateVersionChain.prototype.getEvaluatedCommandPage;
    using routedV2 = vi
      .spyOn(AggregateVersionChain.prototype, 'getEvaluatedCommandPage')
      .mockImplementation(function (this: AggregateVersionChain, page) {
        if (this.key.aggregateId !== aggregateId)
          return readPage.call(this, page);
        return withFixtureHostedHistoryRoute(() => readPage.call(this, page));
      });
    const clipped = {
      _tag: 'Failure',
      failure: { code: 'aggregate-branch-history-page-out-of-range' },
    };
    await source.setAggregateTimeHistoryEnrollment(7, 2, branchIndex);
    expect(
      (await nested.readHostedHistoryPage({ afterIndex: branchIndex })).result,
    ).toMatchObject(clipped);
    await source.setAggregateTimeHistoryEnrollment(7, 2, branchIndex + 1);
    await source.setAggregateTimeHistoryEnrollment(2, 1, branchIndex - 1);
    expect(
      (await nested.readHostedHistoryPage({ afterIndex: branchIndex - 1 }))
        .result,
    ).toMatchObject(clipped);
    await source.setAggregateTimeHistoryEnrollment(2, 1, branchIndex);
    expect(
      (await nested.readHostedHistoryPage({ afterIndex: branchIndex - 1 }))
        .result,
    ).toEqual(inheritedPage);
    expect(
      (await nested.readHostedHistoryPage({ afterIndex: branchIndex })).result,
    ).toEqual(suffixPage);
  },
);

testV2(
  'resumes a partially imported Aggregate branch after eviction',
  async () => {
    const aggregateId = 'acc_page_resume';
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(chainName(aggregateId));
    const fixtureChain = env.AGGREGATE_TIME_CHAIN.getByName(
      chainName(aggregateId),
    );
    const command = {
      ...reservationInput,
      aggregateId,
    };
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    await fixtureChain.stageAggregateTimePrefix(command);
    await acceptAccountReleases(1, 2);
    await evictDurableObject(fixtureChain);
    await fixtureChain.enrollAggregateTimeReleases();
    const child = localRepo(aggregateId, 2);
    using startup = vi
      .spyOn(AggregateVersionRepo.prototype, 'onRepoStartup')
      .mockReturnValueOnce(Effect.void);
    using replayStartup = vi
      .spyOn(AggregateVersionRepo.prototype, replayRepoStartup)
      .mockReturnValueOnce(Effect.void);
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const first = (
      await source.readAggregateBranchPage({
        aggregateVersion: 2,
        cursor: null,
      })
    ).result;
    if (first._tag === 'Failure') expect.fail(JSON.stringify(first));
    expect(first.success.checkpoint).toBeNull();
    expect(first.success.rows).toHaveLength(64);
    // Interrupt after the first real predecessor page and cursor have committed.
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(child, ({ db, schema }) => {
      importBranchPage(
        db,
        accountV2.models,
        null,
        first.success,
        schema.materializationHead.aggregateIndex,
      );
      const last = first.success.rows.at(-1)!;
      expect(readBranchImport(db)).toMatchObject({
        cursor: { resourceId: last.resourceId },
        checkpoint: null,
        acknowledged: false,
      });
    });
    const second = await source.admitDirectCommand({
      command: {
        ...accountInput,
        aggregateId: command.aggregateId,
        commandName: 'observeTime',
      },
    });
    expect(second.result).toMatchObject({ success: { aggregateIndex: 2 } });
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    startup.mockRestore();
    replayStartup.mockRestore();
    await evictDurableObject(child);
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(child, ({ db }) => {
      expect(
        db.select().from(accountV2.models.reservation.drizzleSchema).all(),
      ).toHaveLength(65);
      expect(readBranchImport(db)).toMatchObject({
        acknowledged: true,
        checkpoint: { caughtUpThrough: 2 },
      });
    });
    const predecessor = await aggregateHistory(aggregateId, 1);
    const successor = await aggregateHistory(aggregateId, 2);
    const atFinalPage = { aggregateIndex: 2 };
    const original = (await predecessor.getEvaluatedCommand(atFinalPage))
      .result;
    expect(original).toMatchObject({ success: { commandName: 'observeTime' } });
    expect((await successor.getEvaluatedCommand(atFinalPage)).result).toEqual(
      original,
    );
  },
);

testV2(
  'bounds Aggregate resource pages in serialized bytes and advances past an oversized row',
  async () => {
    await acceptAccountReleases(1, 2);
    const repo = localRepo('acc_page_size', 2);
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(repo, ({ db, schema }) => {
      const read = (cursor: IResourceBranchCursor | null) =>
        readAggregatePage(db, accountV2, cursor, 0);
      const marker = (resourceId: string) => ({
        modelName: 'reservation',
        resourceId,
        lastIndex: 0,
        deleted: true,
      });
      const first = marker('a' + '"'.repeat(300_000));
      const second = marker('b' + '"'.repeat(300_000));
      db.insert(schema.resourceChangeIndex).values([first, second]).run();
      const page = read(null);
      expect(page.rows.map(row => row.resourceId)).toEqual([first.resourceId]);
      expect(page.checkpoint).toBeNull();
      expect(
        new TextEncoder().encode(JSON.stringify(page)).byteLength,
      ).toBeLessThanOrEqual(1_048_576);
      expect(read(first).rows.map(row => row.resourceId)).toEqual([
        second.resourceId,
      ]);
      const oversized = marker('z' + '"'.repeat(524_288));
      const tail = marker('zz');
      db.insert(schema.resourceChangeIndex).values([oversized, tail]).run();
      const singleton = read(second);
      expect(singleton.rows.map(row => row.resourceId)).toEqual([
        oversized.resourceId,
      ]);
      expect(singleton.checkpoint).toBeNull();
      const final = read(oversized);
      expect(final.rows.map(row => row.resourceId)).toEqual([tail.resourceId]);
      expect(final.checkpoint?.caughtUpThrough).toBe(0);
    });
  },
);
