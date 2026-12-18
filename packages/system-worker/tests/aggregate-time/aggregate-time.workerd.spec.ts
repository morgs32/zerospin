import type { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readPage as readAggregatePage } from '@zerospin/owner-release-worker/AggregateVersionRepo/readPage';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, type DurableObject } from 'cloudflare:workers';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import type { IAdmittedAggregateCommand } from '../../src/AggregateChain/types.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { decodeAggregateEvaluatedCommandRow } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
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
import { testIn } from '../workerdProject.ts';

import {
  aggregateEvaluationTimes,
  resetEvaluationTimes,
} from './observeTimeV2.ts';
import config, { accountV2, codecCounts, system } from './system.ts';

const testSystem = testIn('aggregate-time');
const testV2 = testIn('aggregate-time-v2');
const testV3 = testIn('aggregate-time-v3');
const testV4 = testIn('aggregate-time-v4');
const testV5 = testIn('aggregate-time-v5');
const testV6 = testIn('aggregate-time-v6');

interface IAggregateTimeFixtureChain extends DurableObject {
  stageAggregateTimePrefix(
    command: typeof DirectSystemAggregateCommandSchema.Type,
  ): Promise<IAdmittedAggregateCommand['id']>;
  enrollAggregateTimeReleases(): Promise<void>;
}

declare global {
  namespace Cloudflare {
    interface Env {
      AGGREGATE_TIME_SYSTEM?: {
        selectAggregateTimeSpec(spec: ISystemSpec): Promise<void>;
      };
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

const aggregateHistory = (aggregateId: string, aggregateVersion: number) =>
  Effect.runPromise(
    getAggregateVersionChain({
      key: aggregateKey(aggregateId, aggregateVersion),
    }),
  );

const aggregateRepo = (aggregateId: string, aggregateVersion: number) =>
  Effect.runPromise(
    getAggregateVersionRepo({
      key: aggregateKey(aggregateId, aggregateVersion),
    }),
  );

async function chainRows(
  source: Pick<AggregateChain, 'getRepoTableRows'>,
  tableName: string,
) {
  const { result } = await source.getRepoTableRows({ tableName });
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
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  // Fixture owners serve the full immutable executable snapshot.
  // Retain it before opening a release, while the root serves the selected view.
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
}

beforeEach(() => {
  resetEvaluationTimes();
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

testSystem(
  'initializes simultaneous branches at independent checkpoints and rebuilds at enrollment',
  async () => {
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_branch/account`,
    );
    const command = (commandName: string) => ({
      kind: 'system' as const,
      aggregateName: 'account',
      aggregateVersion: 1,
      aggregateId: 'acc_branch',
      commandName,
      contractVersion: 1,
      payload: '{}',
    });
    expect(
      (
        await source.admitDirectSystemCommand({
          command: command('reserveBatch'),
        })
      ).result._tag,
    ).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const predecessor = await aggregateHistory('acc_branch', 1);
    const parent = await aggregateRepo('acc_branch', 1);
    async function readReservations(repo: typeof parent, index: number) {
      const first = (await repo.readPage(null, 0)).result;
      if (first._tag === 'Failure') expect.fail(JSON.stringify(first));
      expect(first.success.checkpoint).toBeNull();
      expect(first.success.rows).toHaveLength(64);
      const { lastIndex, modelName, resourceId } = first.success.rows[63]!;
      const last = (
        await repo.readPage({ lastIndex, modelName, resourceId }, 0)
      ).result;
      if (last._tag === 'Failure') expect.fail(JSON.stringify(last));
      expect(last.success.checkpoint?.caughtUpThrough).toBe(index);
      expect(last.success.rows).toHaveLength(1);
      return [...first.success.rows, ...last.success.rows];
    }
    const resources = await readReservations(parent, 1);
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
    expect(await readReservations(child, 1)).toEqual(resources);
    expect(await readReservations(parent, 1)).toEqual(resources);
    expect(
      (await source.prepareAggregatePredecessor({ aggregateVersion: 3 }))
        .result,
    ).toMatchObject({
      success: { aggregateVersion: 2, aggregateIndex: 1 },
    });

    expect(
      (
        await source.admitDirectSystemCommand({
          command: command('observeTime'),
        })
      ).result._tag,
    ).toBe('Success');
    const rebuild = await aggregateRepo('acc_branch', 3);
    expect((await rebuild.awaitStartup()).result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    using subscriber = await child.replayCommandsFanoutSubscriber(
      aggregateKey('acc_branch', 2),
    );
    expect((await subscriber.catchup(2)).result._tag).toBe('Success');
    expect(await readReservations(child, 2)).toEqual(resources);
    const history = await aggregateHistory('acc_branch', 2);
    expect(
      (await history.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toEqual(
      (await predecessor.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    );
    expect(
      (await history.getEvaluatedCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      success: {
        commandName: 'observeTime',
        outcome: { result: { _tag: 'Success' } },
      },
    });
    expect(
      (
        await (
          await aggregateHistory('acc_branch', 3)
        ).getEvaluatedCommand({ aggregateIndex: 1 })
      ).result,
    ).toMatchObject({
      success: {
        commandName: 'reserveBatch',
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'aggregate-contract-unsupported' },
          },
        },
      },
    });
    alarm.mockRestore();
    await source.onAlarm();
    // The system runner routes through V7 to V2's own suffix and V1's inherited prefix.
    const nested = await aggregateRepo('acc_branch', 7);
    expect((await nested.awaitStartup()).result._tag).toBe('Success');
    expect(await readReservations(nested, 2)).toEqual(resources);
    expect(await chainRows(source, 'replaySubscribers')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          aggregateVersion: 2,
          initializationThroughIndex: 1,
        }),
        expect.objectContaining({
          aggregateVersion: 3,
          initializationThroughIndex: 1,
        }),
        expect.objectContaining({
          aggregateVersion: 7,
          initializationThroughIndex: 2,
        }),
      ]),
    );
    const nestedHistory = await aggregateHistory('acc_branch', 7);
    for (const afterIndex of [0, 1]) {
      const request = { afterIndex, maxIndex: 2 };
      expect(
        (await nestedHistory.getEvaluatedCommandPage(request)).result,
      ).toEqual((await history.getEvaluatedCommandPage(request)).result);
    }
  },
);

testV2(
  'recovers interrupted branch publication with an empty predecessor and a retained replay suffix',
  async () => {
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_pending/account`,
    );
    const predecessor = await aggregateHistory('acc_pending', 1);
    const childHistory = env.AGGREGATE_VERSION_CHAIN.getByName(
      `avc_${getInstanceSystemId()}/acc_pending/account/2`,
    );
    const child = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_pending/account/2`,
    );
    const input = {
      commandName: 'reserveBatch',
      contractVersion: 1,
      payload: '{}',
      aggregateId: 'acc_pending',
      aggregateName: 'account',
      aggregateVersion: 1,
      kind: 'system' as const,
    };
    const fixtureChain = env.AGGREGATE_TIME_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_pending/account`,
    );
    const admittedId = await fixtureChain.stageAggregateTimePrefix(input);
    await acceptAccountReleases(1, 2);
    await evictDurableObject(fixtureChain);
    await fixtureChain.enrollAggregateTimeReleases();
    expect(await chainRows(source, 'commandProgress')).toMatchObject([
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
      checkpoint: {
        caughtUpThrough: 0,
        dispositionChainHash: genesisDispositionChainHash(),
      },
    });
    const activation = vi
      .spyOn(AggregateVersionRepo.prototype, 'onRepoStartup')
      .mockReturnValueOnce(Effect.void);
    try {
      await runInDurableObject(child, ({ db, schema }) =>
        importBranchPage(
          db,
          accountV2.models,
          null,
          page.success,
          schema.materializationHead.aggregateIndex,
        ),
      );
    } finally {
      activation.mockRestore();
    }
    // V1 publishes the admitted suffix while V2 still holds the compaction floor.
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() => chainRows(source, 'replaySubscribers'))
      .toMatchObject([
        { aggregateVersion: 1, acknowledgedAggregateIndex: 1 },
        {
          aggregateVersion: 2,
          pendingBranchFloor: 0,
          acknowledgedAggregateIndex: 0,
        },
      ]);
    expect(await chainRows(source, 'commands')).toMatchObject([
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
      success: { id: admittedId, outcome: { result: { _tag: 'Success' } } },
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
          result: {
            _tag: 'Failure',
            failure: { code: 'aggregate-contract-unsupported' },
          },
        },
      },
    });
    expect((await source.acknowledgeAggregateBranch(ack)).result._tag).toBe(
      'Success',
    );
    expect(await chainRows(source, 'replaySubscribers')).toMatchObject([
      { aggregateVersion: 1, acknowledgedAggregateIndex: 1 },
      {
        aggregateVersion: 2,
        pendingBranchFloor: null,
        acknowledgedAggregateIndex: 1,
      },
    ]);
    expect(await chainRows(source, 'commands')).toEqual([]);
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
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_drain/account`,
    );
    const admit = (aggregateVersion: 1 | 2) =>
      runInDurableObject(source, async ({ db }, { storage }) => {
        const admitted = db.transaction(tx =>
          config.managedRuntime.runSync(
            appendAggregateCommand(tx, {
              commandName: 'observeTime',
              contractVersion: aggregateVersion,
              payload: '{}',
              aggregateId: 'acc_drain',
              aggregateName: 'account',
              aggregateVersion,
              kind: 'system',
            }),
          ),
        );
        await storage.deleteAlarm();
        return admitted;
      });
    await admit(1);
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const second = await admit(2);
    const pages: number[] = [];
    const readPage = AggregateChain.prototype.readAggregateBranchPage;
    const mark = vi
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
    try {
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
            result: { _tag: 'Success' },
            finalizedAt: expect.any(Date),
          },
        },
      });
    } finally {
      mark.mockRestore();
    }
  },
);

testV3(
  'applies a server extension after shared writes and rolls both back on refusal',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    const registration = await systemRepo.registerSystemSpec({
      spec: makeSystemSpec({ system }),
    });
    expect(registration.result._tag).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_extension/account/3`,
    );
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_extension_success',
      commandName: 'createCounter',
      contractVersion: 1,
      payload: JSON.stringify({ id: 'ctr_good', fail: false }),
      aggregateId: 'acc_extension',
      aggregateName: 'account',
      aggregateVersion: 3,
      aggregateIndex: 1,
      kind: 'system',
      outcome: null,
    };
    await runInDurableObject(repo, async (instance, { storage }) => {
      const retained = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: command,
          aggregateRelease: system.aggregates.account.releases[3],
          key: instance.key,
          mode: 'original',
        }),
      );
      expect(retained?.outcome.result._tag).toBe('Success');
      expect(
        storage.sql.exec('SELECT id, value FROM counter').toArray(),
      ).toEqual([{ id: 'ctr_good', value: 2 }]);
    });
    await runInDurableObject(repo, async (instance, { storage }) => {
      const retained = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: {
            ...command,
            id: 'cmd_extension_failure',
            aggregateIndex: 2,
            payload: JSON.stringify({ id: 'ctr_bad', fail: true }),
          },
          aggregateRelease: system.aggregates.account.releases[3],
          key: instance.key,
          mode: 'original',
        }),
      );
      expect(retained?.outcome.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'extension-refused' },
      });
      expect(
        storage.sql.exec('SELECT id, value FROM counter').toArray(),
      ).toEqual([{ id: 'ctr_good', value: 2 }]);
    });
  },
);

async function finalizeCounterInItsRelease(command: IAdmittedAggregateCommand) {
  const { payload } = command;
  if (payload === null) expect.fail('Expected a counter command payload');
  const aggregateId = command.aggregateId + '_original';
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/` + aggregateId + '/' + command.aggregateName,
  );
  const { result: admission } = await source.admitDirectSystemCommand({
    command: {
      aggregateId,
      aggregateName: command.aggregateName,
      aggregateVersion: command.aggregateVersion,
      commandName: command.commandName,
      contractVersion: command.contractVersion,
      payload,
      kind: 'system',
    },
  });
  if (admission._tag !== 'Success') expect.fail(JSON.stringify(admission));
  expect(admission.success.aggregateIndex).toBe(command.aggregateIndex);
  expect(
    (await source.executeCommandsThrough(command.aggregateIndex)).result._tag,
  ).toBe('Success');
  const { result } = await source.getAggregateCommand({
    aggregateIndex: command.aggregateIndex,
  });
  if (result._tag !== 'Success' || result.success?.outcome == null) {
    expect.fail(JSON.stringify(result));
  }
  return {
    commandId: admission.success.id,
    outcome: result.success.outcome,
  };
}

testV4(
  'replays an originating extension after its release commits',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_extension_success',
      commandName: 'createCounter',
      contractVersion: 1,
      payload: JSON.stringify({ id: 'ctr_good', fail: false }),
      aggregateId: 'acc_extension_replay',
      aggregateName: 'account',
      aggregateVersion: 3,
      aggregateIndex: 1,
      kind: 'system',
      outcome: null,
    };
    const { commandId, outcome: original } =
      await finalizeCounterInItsRelease(command);
    expect(original.result._tag).toBe('Success');
    const replay = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_extension_replay/account/4`,
    );
    await runInDurableObject(replay, async (instance, { storage }) => {
      const retained = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: { ...command, id: commandId, outcome: original },
          aggregateRelease: system.aggregates.account.releases[4],
          key: instance.key,
          mode: 'replay',
          retainedCommand: null,
        }),
      );
      expect(retained?.outcome.result._tag).toBe('Success');
      expect(
        storage.sql.exec('SELECT id, value FROM counter').toArray(),
      ).toEqual([{ id: 'ctr_good', value: 2 }]);
    });
  },
);

testV4(
  'replays only extensions declared by the originating release',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_no_extension',
      commandName: 'createCounter',
      contractVersion: 1,
      payload: JSON.stringify({ id: 'ctr_without', fail: false }),
      aggregateId: 'acc_without',
      aggregateName: 'account',
      aggregateVersion: 5,
      aggregateIndex: 1,
      kind: 'system',
      outcome: null,
    };
    const { commandId, outcome: original } =
      await finalizeCounterInItsRelease(command);
    const replayRepo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_without/account/4`,
    );
    await runInDurableObject(replayRepo, async (instance, { storage }) => {
      const replay = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: { ...command, id: commandId, outcome: original },
          aggregateRelease: system.aggregates.account.releases[4],
          key: instance.key,
          mode: 'replay',
          retainedCommand: null,
        }),
      );
      expect(replay?.outcome.result._tag).toBe('Success');
      expect(
        storage.sql.exec('SELECT id, value FROM counter').toArray(),
      ).toEqual([{ id: 'ctr_without', value: 1 }]);
    });
  },
);

testV5(
  'allows replay to succeed without a target extension after an original extension refusal',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_refused_extension',
      commandName: 'createCounter',
      contractVersion: 1,
      payload: JSON.stringify({ id: 'ctr_refused', fail: true }),
      aggregateId: 'acc_refused',
      aggregateName: 'account',
      aggregateVersion: 3,
      aggregateIndex: 1,
      kind: 'system',
      outcome: null,
    };
    const { commandId, outcome: original } =
      await finalizeCounterInItsRelease(command);
    expect(original.result._tag).toBe('Failure');
    const replayRepo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_refused/account/5`,
    );
    await runInDurableObject(replayRepo, async (instance, { storage }) => {
      const replay = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: { ...command, id: commandId, outcome: original },
          aggregateRelease: system.aggregates.account.releases[5],
          key: instance.key,
          mode: 'replay',
          retainedCommand: null,
        }),
      );
      expect(replay?.outcome.result._tag).toBe('Success');
      expect(
        storage.sql.exec('SELECT id, value FROM counter').toArray(),
      ).toEqual([{ id: 'ctr_refused', value: 1 }]);
    });
  },
);

testV6.each([
  {
    fail: true,
    originalTag: 'Failure',
    replayTag: 'Success',
    expected: [{ id: 'ctr_independent', value: 11 }],
  },
  { fail: false, originalTag: 'Success', replayTag: 'Failure', expected: [] },
] as const)(
  'evaluates both declared extensions independently and suppresses replay work: $originalTag to $replayTag',
  async ({ fail, originalTag, replayTag, expected }) => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_independent',
      commandName: 'createCounter',
      contractVersion: 1,
      payload: JSON.stringify({ id: 'ctr_independent', fail }),
      aggregateId: 'acc_independent',
      aggregateName: 'account',
      aggregateVersion: 3,
      aggregateIndex: 1,
      kind: 'system',
      outcome: null,
    };
    const { commandId, outcome: original } =
      await finalizeCounterInItsRelease(command);
    expect(original.result._tag).toBe(originalTag);
    const replayRepo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_independent/account/6`,
    );
    await runInDurableObject(replayRepo, async (instance, { storage }) => {
      const replay = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: { ...command, id: commandId, outcome: original },
          aggregateRelease: system.aggregates.account.releases[6],
          key: instance.key,
          mode: 'replay',
          retainedCommand: null,
        }),
      );
      expect(replay?.outcome.result._tag).toBe(replayTag);
      expect(
        storage.sql.exec('SELECT id, value FROM counter').toArray(),
      ).toEqual(expected);
      expect(
        replay?.operations.some(
          operation =>
            operation.operationName === 'external' ||
            operation.operationName === 'command',
        ),
      ).toBe(false);
    });
  },
);

testV6('decodes source JSON once during server materialization', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  codecCounts.encodes = 0;
  codecCounts.decodes = 0;
  const repo = env.AGGREGATE_VERSION_REPO.getByName(
    `avr_${getInstanceSystemId()}/acc_codec/account/6`,
  );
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
          kind: 'system',
          outcome: null,
        },
        aggregateRelease: system.aggregates.account.releases[6],
        key: instance.key,
        mode: 'original',
      }),
    );
    expect(retained?.outcome.result._tag).toBe('Success');
  });
  expect(codecCounts).toEqual({ encodes: 0, decodes: 1 });
});

testV2.each(['original', 'replay'] as const)(
  'freezes Aggregate adapters, guards and programs at finalizedAt during %s evaluation',
  async mode => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_time/account/2`,
    );
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_time',
      commandName: 'observeTime',
      contractVersion: 1,
      payload: '{}',
      aggregateId: 'acc_time',
      aggregateName: 'account',
      aggregateVersion: mode === 'original' ? 2 : 1,
      aggregateIndex: 1,
      kind: 'system',
      outcome:
        mode === 'replay'
          ? {
              finalizedAt: new Date(1_000),
              result: { _tag: 'Success', success: 1_000 },
            }
          : null,
    };
    const firstObservation = aggregateEvaluationTimes.length;
    let wallTime = mode === 'original' ? 1_000 : 90_000;
    const evaluated = await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        Clock.clockWith(liveClock =>
          Effect.gen(function* () {
            const retained = yield* materializeCommandTx(instance.db, {
              commitWithRecovery: instance.repoAlarms.commitWithRecovery,
              row: command,
              aggregateRelease: system.aggregates.account.releases[2],
              key: instance.key,
              ...(mode === 'original'
                ? { mode }
                : { mode, retainedCommand: null }),
            });
            return {
              command: retained,
              liveTime: yield* Clock.currentTimeMillis,
            };
          }).pipe(
            Effect.provideService(Clock.Clock, {
              ...liveClock,
              currentTimeMillisUnsafe: () => wallTime,
              currentTimeMillis: Effect.sync(() => {
                const sampled = wallTime;
                wallTime = 90_000;
                return sampled;
              }),
              currentTimeNanosUnsafe: () => BigInt(wallTime) * 1_000_000n,
              currentTimeNanos: Effect.sync(
                () => BigInt(wallTime) * 1_000_000n,
              ),
            }),
          ),
        ),
      ),
    );
    expect(aggregateEvaluationTimes.slice(firstObservation)).toEqual([
      { phase: 'adapter', millis: 1_000 },
      { phase: 'guard', millis: 1_000 },
      { phase: 'program', millis: 1_000 },
    ]);
    expect(evaluated.command).toMatchObject({
      ...command,
      outcome: {
        result: { _tag: 'Success', success: 1_000 },
        finalizedAt: new Date(1_000),
      },
      operations: [],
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

testV2(
  'publishes an inherited Aggregate checkpoint once and serves it to both fanouts after eviction',
  async () => {
    await acceptAccountReleases(1, 2);
    const aggregateId = 'acc_inherit';
    const predecessor = await aggregateHistory(aggregateId, 1);
    const child = await aggregateHistory(aggregateId, 2);
    const id = 'cmd_inherit';
    const outcome = {
      result: { _tag: 'Success' as const, success: 1 },
      finalizedAt: new Date(1234),
    };
    const checkpoint = {
      caughtUpThrough: 1,
      dispositionChainHash: advanceDispositionChainHash({
        previousDispositionChainHash: genesisDispositionChainHash(),
        aggregateIndex: 1,
        commandId: id,
        outcome,
      }),
    };
    const command = {
      id,
      aggregateName: 'account',
      aggregateId,
      aggregateIndex: 1,
      aggregateVersion: 1,
      kind: 'system' as const,
      commandName: 'observeTime',
      contractVersion: 1,
      payload: '{}',
      dispositionChainHash: checkpoint.dispositionChainHash,
      outcome,
      operations: [],
    } as const;
    expect(
      (await child.appendEvaluatedCommands({ commands: [command] })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-branch-history-uninitialized' },
    });
    expect(
      (await child.initializeBranchHistory(checkpoint)).result,
    ).toMatchObject({
      failure: {
        code: 'aggregate-predecessor-history-missing',
        extra: { retryable: true },
      },
    });
    expect(
      (await predecessor.appendEvaluatedCommands({ commands: [command] }))
        .result._tag,
    ).toBe('Success');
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
    expect((await child.initializeBranchHistory(checkpoint)).result._tag).toBe(
      'Success',
    );
    await evictDurableObject(child);
    expect((await child.initializeBranchHistory(checkpoint)).result._tag).toBe(
      'Success',
    );
    using actor = await child.actorVersionChainFanout;
    const expected = {
      _tag: 'Success',
      success: { rows: [command], lastIndex: 1 },
    };
    expect((await actor.getPage({ afterIndex: 0 })).result).toEqual(expected);
    expect(
      (await child.getEvaluatedCommandPage({ afterIndex: 0 })).result,
    ).toEqual(expected);
    expect(
      await runInDurableObject(child, ({ db, schema }) =>
        db.select().from(schema.archives).all(),
      ),
    ).toEqual([{ firstAggregateIndex: 2 }]);
  },
);

testV2(
  'resumes a partially imported Aggregate branch after eviction',
  async () => {
    const aggregateId = 'acc_page_resume';
    await acceptAccountReleases(1);
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_page_resume/account`,
    );
    const fixtureChain = env.AGGREGATE_TIME_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_page_resume/account`,
    );
    const command = {
      kind: 'system' as const,
      aggregateId,
      aggregateName: 'account',
      aggregateVersion: 1,
      commandName: 'reserveBatch',
      contractVersion: 1,
      payload: '{}',
    };
    await fixtureChain.stageAggregateTimePrefix(command);
    await acceptAccountReleases(1, 2);
    await evictDurableObject(fixtureChain);
    await fixtureChain.enrollAggregateTimeReleases();
    const child = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_page_resume/account/2`,
    );
    const startup = vi
      .spyOn(AggregateVersionRepo.prototype, 'onRepoStartup')
      .mockReturnValueOnce(Effect.void);
    try {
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
      expect(
        (
          await source.admitDirectSystemCommand({
            command: { ...command, commandName: 'observeTime' },
          })
        ).result._tag,
      ).toBe('Success');
      expect((await source.executeCommandsThrough(2)).result._tag).toBe(
        'Success',
      );
    } finally {
      startup.mockRestore();
    }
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
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_page_size/account/2`,
    );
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
