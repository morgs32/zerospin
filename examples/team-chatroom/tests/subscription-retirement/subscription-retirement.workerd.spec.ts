import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  getOwnerReleaseBindingName,
  getOwnerReleaseWorkerName,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { getServiceSelectionBindings } from '@zerospin/core/system/selectionSubscriptions';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the real Workerd catalog and publisher. */
import { AggregateChain } from '../../../../packages/system-worker/src/AggregateChain/AggregateChain.ts';
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { makeWorkerRpcEnvelope } from '../../../../packages/system-worker/src/runWorkerInvocation/runWorkerInvocation.ts';
import {
  decodeHostedDeployment,
  hostedDeployment,
} from '../../../../packages/system-worker/src/SystemRepo/hostedDeployment/hostedDeployment.ts';
import { pendingHostedAttemptPrefix } from '../../../../packages/system-worker/src/SystemRepo/hostedPlacement.ts';
import {
  initializeInstanceSelections,
  subscribeServiceSelection,
} from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { makePinnedReads } from '../../../../packages/system-worker/src/SystemRepo/releaseUse/makePinnedReads.ts';
import { authorizeSelectionEnrollment } from '../../../../packages/system-worker/src/SystemRepo/retireRelease/selectionRetirement.ts';
import { selectionReadinessKey } from '../../../../packages/system-worker/src/SystemRepo/selectionReadiness.ts';
import { SystemRepo } from '../../../../packages/system-worker/src/SystemRepo/SystemRepo.ts';
import { getInstanceSystemId } from '../../../../packages/system-worker/src/workerConfiguration/getInstanceSystemId.ts';
import { readRepoStorage } from '../../../../packages/system-worker/tests/repo-lifecycle/readRepoStorage.ts';
import { deferAlarm } from '../selection/deferAlarm.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { profileServiceV2 } from '../selection/profileServiceV2.ts';
import { subscribedUsersV1 } from '../selection/subscribedUsersV1.ts';

import { directoryOrganizationV2 } from './directoryOrganizationV2.ts';
import { subscribedDirectoryOrganizationV3 } from './subscribedDirectoryOrganizationV3.ts';
import { system } from './system.ts';
import { versionPinnedUsersV1 } from './versionPinnedUsersV1.ts';

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: {
        SystemRepo: typeof SystemRepo;
        AggregateChain: typeof AggregateChain;
      };
      durableNamespaces: 'SystemRepo' | 'AggregateChain';
    }
  }
}

const organization = { aggregateName: 'organization', aggregateVersion: 1 };
const branch = { ...organization, aggregateVersion: 2 };
const users = { serviceName: 'users', serviceVersion: 1 };
const systemId = getInstanceSystemId();
const credential = 'hosted-subscription-retirement';
const spec = makeSystemSpec({ system });
const modules = [
  { release: branch, buildSha256: 'd'.repeat(64) },
  { release: users, buildSha256: 'a'.repeat(64) },
  { release: organization, buildSha256: 'b'.repeat(64) },
] as const;
const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
const pins = modules.map(makeFixturePin);
const begin = {
  action: 'begin',
  ...attempt,
  spec,
  modules,
  expectedServingOrder: 0,
  expectedCatalogOrder: 0,
};
const commit = { action: 'commit', ...attempt, pins };

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

function makeFixturePin(module: {
  release: IOwnerRelease;
  buildSha256: string;
}) {
  const { release, buildSha256 } = module;
  return {
    release,
    buildSha256,
    installationId: crypto.randomUUID(),
    versionId: getOwnerReleaseWorkerName('test-system', release),
    namespaceIds: { Repo: 'owner' },
  };
}

function hostedFixture(state: DurableObjectState) {
  const alarm = deferAlarm(state.storage);
  const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
  const repo = new SystemRepo(state, routing);
  return {
    repo,
    alarm,
    deploy: (input: unknown) =>
      withEnv(routing, () => repo.hostedDeployment(credential, input)),
    catalogFixture: {
      db: repo.db,
      kv: state.storage.kv,
      systemId,
      commitWithRecovery: async (persist: () => void) => persist(),
      // Settle the catalog transaction with fixture pins. Application calls
      // exercise release access through the ordinary Workerd bindings.
      awaitReadiness: async () => [],
    },
  };
}

/**
 * 1. Retain two ordered hosted catalogs with one subscriber still pending.
 * 2. Refuse a pending evaluator omitted from the newer catalog.
 * 3. Reselect the earlier catalog and authorize its exact pending evaluator.
 */
it('enrolls an exact pending subscriber when a retained hosted catalog is selected again', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const owner = spec.aggregates.organization!;
  const body = {
    ...spec,
    aggregates: {
      organization: { ...owner, releases: { 1: owner.releases[1]! } },
    },
  };
  const newer = { ...body, hash: hashSystemSpec(body) };
  const newerModules = modules.slice(1);
  const newerPins = pins.slice(1);
  const second = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const retry = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
  const key = { ...organization, systemId, aggregateId: 'retained-catalog' };
  const [binding] = getServiceSelectionBindings(spec, key);
  const [omittedBinding] = getServiceSelectionBindings(spec, {
    ...key,
    ...branch,
  });
  assert(binding && omittedBinding);

  await runInDurableObject(catalog, async (_, state) => {
    const { repo, deploy, catalogFixture } = hostedFixture(state);
    const { db, kv } = catalogFixture;
    const failReadiness = async () => ['selection-outcome-failed'];

    // 1 — Failed owner readiness installs each catalog without publishing readiness.
    expect(await deploy(begin)).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment(commit),
        awaitReadiness: failReadiness,
      }),
    ).toMatchObject({ outcome: 'failed' });
    expect(
      await deploy({
        ...begin,
        ...second,
        spec: newer,
        modules: newerModules,
        expectedCatalogOrder: 1,
      }),
    ).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment({
          ...commit,
          ...second,
          pins: newerPins,
        }),
        awaitReadiness: failReadiness,
      }),
    ).toMatchObject({ outcome: 'failed' });
    expect(kv.get(selectionReadinessKey(organization))).toBe('pending');
    expect(kv.get(selectionReadinessKey(branch))).toBe('pending');

    // 2 — Retained declarations alone cannot authorize the omitted pending branch.
    const authorize = (
      binding: typeof omittedBinding,
      subscriber: IOwnerRelease,
    ) => authorizeSelectionEnrollment(db, { kv, binding, subscriber });
    const omitted = await Effect.runPromise(
      Effect.flip(
        subscribeServiceSelection({
          binding: omittedBinding,
          authorize,
        }),
      ),
    );
    expect(omitted).toMatchObject({ code: 'owner-release-not-ready' });

    // 3 — The current catalog chooses readiness even though the newest retained
    // declaration lookup still resolves the newer exact subscriber.
    expect(
      await deploy({ ...begin, ...retry, expectedCatalogOrder: 2 }),
    ).toEqual({ status: 'ready' });
    const result = await hostedDeployment({
      ...catalogFixture,
      command: decodeHostedDeployment({ ...commit, ...retry }),
      awaitReadiness: async () => {
        expect((await repo.getAcceptedSystemSpec()).result).toMatchObject({
          _tag: 'Success',
          success: { hash: spec.hash },
        });
        expect(
          (await repo.getAcceptedSystemSpec(organization)).result,
        ).toMatchObject({
          _tag: 'Success',
          success: { hash: newer.hash },
        });
        const wrongSelection = {
          ...binding,
          actorVersion: binding.actorVersion + 1,
        };
        const mismatch = await Effect.runPromise(
          Effect.flip(
            subscribeServiceSelection({ binding: wrongSelection, authorize }),
          ),
        );
        expect(mismatch).toMatchObject({ code: 'selection-binding-mismatch' });
        const superseded = await Effect.runPromise(
          Effect.flip(
            subscribeServiceSelection({
              binding,
              authorize: (binding, subscriber) =>
                authorizeSelectionEnrollment(db, {
                  kv,
                  binding,
                  subscriber,
                  isCurrent: () => false,
                }),
            }),
          ),
        );
        expect(superseded).toMatchObject({ code: 'system-spec-not-accepted' });

        await Effect.runPromise(
          initializeInstanceSelections({
            system: spec,
            key,
            initializationId: retry.attemptId,
            authorize,
            isAggregateEligible: aggregateVersion =>
              aggregateVersion === key.aggregateVersion,
            isServiceEligible: () => true,
          }),
        );
        return [];
      },
    });
    expect(result).toMatchObject({ outcome: 'activated', servingOrder: 3 });
    expect(kv.get(selectionReadinessKey(organization))).toBe('ready');
  });
});

/**
 * 1. Omit executable subscribers before any instance exists.
 * 2. Exercise publisher access while its retained consumers block retirement.
 * 3. Retire the consumers before the publisher.
 */
it('keeps Users open before first enrollment when its consumers are omitted', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const publisher = system.services.users.releases[1];
  const services = {
    users: { releases: { 1: publisher, 2: profileServiceV2 } },
  };
  const publisherOnly = makeSystemSpec({
    system: makeSystem({ name: system.name, services, aggregates: {} }),
  });

  // 1 — Omit executable subscribers before any instance exists.
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    for (const consumer of [organization, branch]) {
      expect(
        (await repo.getExecutableOwnerSpec(consumer)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-not-ready' },
      });
    }
    expect((await repo.initialize()).result._tag).toBe('Success');
    for (const consumer of [organization, branch]) {
      expect(
        (await repo.getExecutableOwnerSpec(consumer)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { hash: spec.hash },
      });
    }
    expect(
      (await repo.registerSystemSpec({ spec: publisherOnly })).result._tag,
    ).toBe('Success');
    expect((await repo.getAcceptedSystemSpec()).result).toMatchObject({
      _tag: 'Success',
      success: { hash: publisherOnly.hash, aggregates: {} },
    });
    for (const consumer of [organization, branch]) {
      expect(
        (await repo.getExecutableOwnerSpec(consumer)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { hash: spec.hash },
      });
    }
    expect(
      Array.from(storage.kv.list({ prefix: 'pending-selection-enrollment/' })),
    ).toEqual([]);
    expect(
      (
        await repo.hasAggregate({
          aggregateName: 'organization',
          aggregateId: 'acme',
        })
      ).result,
    ).toEqual({
      _tag: 'Success',
      success: false,
    });
    expect(Array.from(storage.kv.list({ prefix: 'releaseUse/' }))).toEqual([]);
    const unpinned = { ...users, serviceVersion: 2 };
    expect((await repo.retireRelease(unpinned)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release: unpinned },
    });
    expect((await repo.retireRelease(users)).result).toEqual({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release: users,
        blockers: [organization, branch].map(source => ({
          status: 'dependency',
          source,
          caller: 'memberProfilePublisher',
          binding: 'subscription',
          release: users,
        })),
      },
    });
  });

  // 2 — Exercise publisher access while its retained consumers block retirement.
  const api = getNativeSystemApi(systemId);
  const read = api.executeServiceQuery({
    ...users,
    query: makeQueryDbVersion(publisher).findMany(publisher.models.profile),
  });
  expect(await Effect.runPromise(read)).toEqual([]);
  expect(
    await Effect.runPromise(
      api.executeServiceCommand(publisher, {
        contractName: 'saveProfile',
        payload: { userId: 'alice', organizationId: 'acme', username: 'Alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await Effect.runPromise(read)).toMatchObject([{ username: 'Alice' }]);

  // 3 — Retire the consumers before the publisher.
  for (const release of [branch, organization]) {
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
  }
  expect(
    await Effect.runPromise(
      api.executeServiceCommand(publisher, {
        contractName: 'saveProfile',
        payload: {
          userId: 'alice',
          organizationId: 'acme',
          username: 'Alicia',
        },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await Effect.runPromise(read)).toMatchObject([{ username: 'Alicia' }]);

  expect((await catalog.retireRelease(users)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release: users },
  });
});

/**
 * 1. Hold an admitted pinned read.
 * 2. Fence new application reads and require provenance for private drain work.
 * 3. Finish the admitted read and retire the release.
 */
it('fences overlapping pinned reads while an already admitted read finishes', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const repoName = `avr_${systemId}/acme/organization/1`;
  const readers = makePinnedReads({
    release: organization,
    repoName,
    repoType: 'AggregateVersionRepo',
    durableObjectId: 'pinned-read-fixture',
  });
  const binding = getOwnerReleaseBindingName(organization);
  const owner = env[binding];
  assert(owner);
  const routing = {
    ...env,
    [binding]: new Proxy(owner, {
      get(target, method) {
        if (method === 'inspectAggregatePinnedReads') {
          const inspect: typeof owner.inspectAggregatePinnedReads = async (
            _key,
            registrationId,
          ) =>
            Effect.runPromise(
              makeWorkerRpcEnvelope(
                Effect.sync(() => readers.inspect(registrationId)),
              ),
            );
          return inspect;
        }
        const value: unknown = Reflect.get(target, method);
        return typeof value === 'function'
          ? (...args: unknown[]) => Reflect.apply(value, target, args)
          : value;
      },
    }),
  };
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );

    expect(
      (
        await repo.registerAggregate({
          aggregateName: organization.aggregateName,
          aggregateId: 'acme',
        })
      ).result._tag,
    ).toBe('Success');
    expect((await repo.initialize()).result._tag).toBe('Success');

    // 1 — Hold an admitted pinned read.
    const first = readers.runNamed('profiles', async () => {
      entered.resolve();
      await resume.promise;
      return { _tag: 'Success', success: ['first read'] };
    });
    try {
      await Promise.race([
        entered.promise,
        first.then(() =>
          expect.fail('The pinned read returned before it was held'),
        ),
      ]);

      // 2 — Fence new application reads and require provenance for private drain work.
      const retirement = await withEnv(routing, () =>
        repo.retireRelease(organization),
      );
      expect(retirement).toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            status: 'blocked',
            release: organization,
            blockers: [
              { status: 'active', reads: [{ method: 'profiles', count: 1 }] },
            ],
          },
        },
      });
      const chain = Effect.runSync(
        AggregateChain.getRepo({
          key: {
            systemId,
            aggregateName: organization.aggregateName,
            aggregateId: 'acme',
          },
        }),
      );
      const repoName = chain.id.name;
      assert(repoName);
      const registration = {
        release: organization,
        repoType: 'AggregateChain',
        repoName,
        durableObjectId: chain.id.toString(),
        registrationId: crypto.randomUUID(),
      } as const;
      expect((await repo.registerChainDrain(registration)).result._tag).toBe(
        'Success',
      );
      expect(
        (
          await chain.admitFromAggregateChain({
            source: {
              systemId,
              aggregateName: organization.aggregateName,
              aggregateId: 'acme',
            },
            position: { sourceIndex: 1, operationIndex: 0 },
            command: {
              ...organization,
              aggregateId: 'acme',
              commandName: 'sendMessage',
              contractVersion: 1,
              payload: '{}',
            },
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
      expect(
        (await chain.getAggregateCommand({ aggregateIndex: 1 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { commandName: 'startSubscription' },
      });
      expect(
        (await chain.getAggregateCommand({ aggregateIndex: 2 })).result,
      ).toEqual({
        _tag: 'Success',
        success: null,
      });
      const read = vi.fn(
        async () => ({ _tag: 'Success', success: ['later read'] }) as const,
      );
      await expect(readers.runNamed('profiles', read)).rejects.toMatchObject({
        code: 'owner-release-retired',
      });
      expect(read).not.toHaveBeenCalled();
    } finally {
      resume.resolve();
    }

    // 3 — Finish the admitted read and retire the release.
    expect(await first).toEqual({ _tag: 'Success', success: ['first read'] });
    expect((await repo.retireRelease(organization)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release: organization },
    });
  });
});

/**
 * 1. Admit the parent and hold its exact external continuation.
 * 2. Close new application admission and refuse mismatched continuation evidence.
 * 3. Resume the original continuation and verify its retained outcome.
 */
it('settles an admitted Aggregate external continuation while its release is fenced', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const aggregateId = 'draining-organization';
  await runInDurableObject(catalog, (_, { storage }) => {
    deferAlarm(storage);
  });
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect(
    (
      await catalog.registerAggregate({
        aggregateName: branch.aggregateName,
        aggregateId,
      })
    ).result._tag,
  ).toBe('Success');
  expect((await catalog.initialize()).result._tag).toBe('Success');
  expect((await catalog.retireRelease(organization)).result).toMatchObject({
    _tag: 'Success',
    success: { status: 'retired' },
  });

  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: { systemId, aggregateName: branch.aggregateName, aggregateId },
    }),
  );
  const admit = AggregateChain.prototype.admitExternalContinuation;
  let offered: Parameters<typeof admit>[0] | undefined;
  const resume = Promise.withResolvers<void>();
  let completed: Awaited<ReturnType<typeof admit>> | undefined;
  let heldParentIndex: number | undefined;
  vi.spyOn(
    AggregateChain.prototype,
    'admitExternalContinuation',
  ).mockImplementation(async function (this: AggregateChain, submission) {
    heldParentIndex ??= submission.parentAggregateIndex;
    if (submission.parentAggregateIndex !== heldParentIndex) {
      return admit.call(this, submission);
    }
    offered = submission;
    await resume.promise;
    const reply = await admit.call(this, submission);
    completed = reply;
    return reply;
  });

  // 1 — Admit the parent and hold its exact external continuation.
  const command = {
    ...branch,
    aggregateId,
    origin: 'direct',
    commandName: 'requestDrain',
    contractVersion: 1,
    payload: '{}',
  } as const;
  const original = (await chain.admitDirectCommand({ command })).result;
  if (original._tag === 'Failure') expect.fail(original.failure.message);
  expect(
    (await chain.executeCommandsThrough(original.success.aggregateIndex)).result
      ._tag,
  ).toBe('Success');
  let submission: Parameters<typeof admit>[0];
  try {
    await expect.poll(() => offered).toBeDefined();
    assert(offered);
    submission = offered;
    expect(submission.parentCommandId).toBe(original.success.id);
    const { parentAggregateIndex, parentCommandId, operationIndex } =
      submission;
    expect(submission.command.commandName).toBe('recordDrain');

    // 2 — Close new application admission and refuse mismatched continuation evidence.
    expect((await catalog.retireRelease(branch)).result).toMatchObject({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release: branch,
        blockers: expect.arrayContaining([
          expect.objectContaining({
            status: 'active',
            work: expect.arrayContaining([
              expect.objectContaining({ parentCommandId, operationIndex }),
            ]),
          }),
        ]),
      },
    });
    expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'owner-release-retired' },
    });
    // The publisher can admit the subscription end while the original work drains.
    await expect
      .poll(
        async () =>
          (
            await chain.getAggregateCommand({
              aggregateIndex: parentAggregateIndex + 1,
            })
          ).result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: { commandName: 'endSubscription' },
      });
    // The assignment exists, but only the matching parent can authorize it.
    const mismatched = await chain.admitExternalContinuation({
      ...submission,
      parentAggregateIndex: parentAggregateIndex + 1,
    });
    expect(mismatched.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'external-continuation-assignment-mismatch' },
    });
    expect(
      (
        await chain.getAggregateCommand({
          aggregateIndex: parentAggregateIndex + 2,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: null });
  } finally {
    resume.resolve();
  }

  // 3 — Resume the original continuation and verify its retained outcome.
  const aggregateIndex = submission.parentAggregateIndex + 2;
  await expect.poll(() => completed).toBeDefined();
  expect(completed?.result).toEqual({
    _tag: 'Success',
    success: { aggregateIndex },
  });
  expect((await chain.executeCommandsThrough(aggregateIndex)).result._tag).toBe(
    'Success',
  );
  expect(
    (await chain.getAggregateCommand({ aggregateIndex })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'continuation',
      commandName: 'recordDrain',
      sourceIndex: submission.parentAggregateIndex,
      operationIndex: submission.operationIndex,
      outcome: { _tag: 'Success' },
    },
  });
  expect((await chain.admitExternalContinuation(submission)).result).toEqual({
    _tag: 'Success',
    success: { aggregateIndex },
  });
  await expect
    .poll(async () => (await catalog.retireRelease(branch)).result)
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', release: branch },
    });
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: aggregateIndex + 1 }))
      .result,
  ).toEqual({ _tag: 'Success', success: null });
  expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
}, 20_000);

/**
 * 1. Hold the first sibling retirement at its shared stream.
 * 2. Fence the second sibling and keep the publisher protected.
 * 3. Allow the last stop after the earlier retirement settles.
 */
it('serializes the two sibling fences before the last shared stream can stop', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const binding = getOwnerReleaseBindingName(users);
  const owner = env[binding];
  assert(owner);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const stop = vi.fn<typeof owner.stopServiceSelection>(async (key, input) => {
    if (input.keepStream) {
      entered.resolve();
      await resume.promise;
    }
    return owner.stopServiceSelection(key, input);
  });
  const routing = {
    ...env,
    [binding]: new Proxy(owner, {
      get(target, method) {
        if (method === 'stopServiceSelection') return stop;
        const value: unknown = Reflect.get(target, method);
        return typeof value === 'function'
          ? (...args: unknown[]) => Reflect.apply(value, target, args)
          : value;
      },
    }),
  };
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect(
      (
        await repo.registerAggregate({
          aggregateName: 'organization',
          aggregateId: 'acme',
        })
      ).result._tag,
    ).toBe('Success');
    expect((await repo.initialize()).result._tag).toBe('Success');

    // 1 — Hold the first sibling retirement at its shared stream.
    const first = Promise.resolve(
      withEnv(routing, () => repo.retireRelease(organization)),
    );
    try {
      // 2 — Fence the second sibling and keep the publisher protected.
      await Promise.race([
        entered.promise,
        first.then(result =>
          expect.fail(
            `Retirement returned before the stop was held: ${JSON.stringify(result)}`,
          ),
        ),
      ]);
      expect(
        await withEnv(routing, () => repo.retireRelease(branch)),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            status: 'blocked',
            release: branch,
            blockers: [{ status: 'selection-stop-pending' }],
          },
        },
      });
      expect(stop).toHaveBeenCalledTimes(1);
      expect((await repo.retireRelease(users)).result).toMatchObject({
        _tag: 'Success',
        success: { status: 'blocked', release: users },
      });
    } finally {
      resume.resolve();
    }

    // 3 — Allow the last stop after the earlier retirement settles.
    expect(await first).toMatchObject({
      result: {
        _tag: 'Success',
        success: { status: 'retired', release: organization },
      },
    });
    await expect
      .poll(
        async () => await withEnv(routing, () => repo.retireRelease(branch)),
      )
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: { status: 'retired', release: branch },
        },
      });
    expect(
      stop.mock.calls.slice(1).map(([, request]) => request.keepStream),
    ).not.toContain(true);
  });
}, 20_000);

/**
 * 1. Hold the first-use enrollment before its Aggregate exists.
 * 2. Retire the consumer and revoke the pending enrollment.
 * 3. Release the delayed request and verify refusal without creating the Aggregate.
 */
it('revokes a first-use enrollment delayed before its Aggregate exists', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const binding = getOwnerReleaseBindingName(users);
  const owner = env[binding];
  assert(owner);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const subscribe = vi.fn<typeof owner.subscribeServiceSelection>(
    async (key, input) => {
      entered.resolve();
      await resume.promise;
      return owner.subscribeServiceSelection(key, input);
    },
  );
  const stop = vi.fn<typeof owner.stopServiceSelection>((key, input) =>
    owner.stopServiceSelection(key, input),
  );
  const routing = {
    ...env,
    [binding]: new Proxy(owner, {
      get(target, method) {
        if (method === 'subscribeServiceSelection') return subscribe;
        if (method === 'stopServiceSelection') return stop;
        const value: unknown = Reflect.get(target, method);
        return typeof value === 'function'
          ? (...args: unknown[]) => Reflect.apply(value, target, args)
          : value;
      },
    }),
  };

  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect((await repo.retireRelease(branch)).result._tag).toBe('Success');
    expect((await repo.initialize()).result._tag).toBe('Success');

    const aggregateId = 'acme';
    const unopened = { _tag: 'Success', success: false };

    // 1 — Hold the first-use enrollment before its Aggregate exists.
    const opening = Promise.resolve(
      withEnv(routing, () =>
        repo.getExecutableOwnerSpec(organization, aggregateId),
      ),
    );
    try {
      // 2 — Retire the consumer and revoke the pending enrollment.
      await Promise.race([
        entered.promise,
        opening.then(result =>
          expect.fail(
            `First use returned before enrollment was held: ${JSON.stringify(result)}`,
          ),
        ),
      ]);
      expect(
        (
          await repo.hasAggregate({
            aggregateName: 'organization',
            aggregateId,
          })
        ).result,
      ).toEqual(unopened);
      expect(
        await withEnv(routing, () => repo.retireRelease(organization)),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: { status: 'retired', release: organization },
        },
      });
      expect(stop).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(users),
        expect.objectContaining({
          keepStream: false,
          binding: expect.objectContaining({ ...organization, aggregateId }),
        }),
      );
    } finally {
      resume.resolve();
    }

    // 3 — Release the delayed request and verify refusal without creating the Aggregate.
    expect(await opening).toMatchObject({
      result: { _tag: 'Failure', failure: { code: 'owner-release-retired' } },
    });
    expect(await subscribe.mock.results[0]?.value).toMatchObject({
      result: { _tag: 'Failure', failure: { code: 'owner-release-retired' } },
    });
    expect(
      (await repo.hasAggregate({ aggregateName: 'organization', aggregateId }))
        .result,
    ).toEqual(unopened);
  });
}, 20_000);

function mixedDependencyCandidates() {
  const { organization: org } = spec.aggregates;
  const { users: publisher } = spec.services;
  const aggregateV3 = { ...organization, aggregateVersion: 3 };
  const usersV2 = { ...users, serviceVersion: 2 };
  const usersV3 = { ...users, serviceVersion: 3 };
  const moduleV3 = { release: aggregateV3, buildSha256: 'c'.repeat(64) };
  const moduleUsersV2 = { release: usersV2, buildSha256: 'e'.repeat(64) };
  const mixedModules = [...modules, moduleV3, moduleUsersV2];
  const subscription = org!.releases[1]!.subscriptions!.memberProfilePublisher!;
  const { branchFrom: _branchFrom, ...predecessor } = org!.releases[2]!;
  const subscribedAggregate = {
    ...predecessor,
    version: 3,
    rebuildFrom: 2,
    apiMethods: ['profiles'],
    subscriptions: {
      memberProfilePublisher: { ...subscription, serviceVersion: 2 },
    },
  };
  const subscribedUsers = {
    ...publisher!.releases[1]!,
    version: 2,
    branchFrom: 1,
  };
  const body = {
    ...spec,
    aggregates: {
      organization: {
        ...org!,
        releases: { ...org!.releases, 3: subscribedAggregate },
      },
    },
    services: {
      users: {
        ...publisher!,
        releases: { ...publisher!.releases, 2: subscribedUsers },
      },
    },
  };
  const grant = { ...aggregateV3, methods: ['profiles'] as const };
  const cyclicBody = {
    ...body,
    services: {
      users: {
        ...publisher!,
        releases: {
          ...publisher!.releases,
          2: { ...subscribedUsers, aggregateApiGrants: [grant] },
        },
      },
    },
  };
  const cyclic = { ...cyclicBody, hash: hashSystemSpec(cyclicBody) };
  const pendingSpec = { ...body, hash: hashSystemSpec(body) };
  const { subscriptions: _subscriptions, ...plainAggregate } =
    subscribedAggregate;
  const readOnlyBody = {
    ...cyclicBody,
    aggregates: {
      organization: {
        ...org!,
        releases: { ...org!.releases, 3: plainAggregate },
      },
    },
  };
  const readOnly = { ...readOnlyBody, hash: hashSystemSpec(readOnlyBody) };
  const mismatchedPinBody = {
    ...body,
    services: {
      users: {
        ...body.services.users,
        releases: {
          ...body.services.users.releases,
          3: {
            ...subscribedUsers,
            version: 3,
            branchFrom: 2,
            aggregateApiGrants: [grant],
          },
        },
      },
    },
  };
  const mismatchedPin = {
    ...mismatchedPinBody,
    hash: hashSystemSpec(mismatchedPinBody),
  };
  const cycle =
    'Executable release dependency cycle: Aggregate organization@3 -[subscription]-> Service users@2 -[read]-> Aggregate organization@3.';
  return {
    aggregateV3,
    usersV3,
    mixedModules,
    cyclic,
    pendingSpec,
    readOnly,
    mismatchedPin,
    cycle,
  };
}

/**
 * 1. Activate the incumbent and test the candidate graph.
 * 2. Use a pending attempt to close the mixed dependency cycle.
 * 3. Verify the refusal and serving catalog after eviction.
 * 4. Exercise the serving publisher after the refused deployment.
 */
it('refuses a mixed subscription and authored read cycle before changing the hosted catalog', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const {
    usersV3,
    mixedModules,
    cyclic,
    pendingSpec,
    readOnly,
    mismatchedPin,
    cycle,
  } = mixedDependencyCandidates();
  const cycleAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
  const pendingAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const cycleBegin = {
    ...begin,
    ...cycleAttempt,
    expectedServingOrder: 1,
    expectedCatalogOrder: 1,
    spec: readOnly,
    modules: mixedModules,
  };
  const servingBefore = await runInDurableObject(catalog, async (_, state) => {
    const { repo, deploy, catalogFixture } = hostedFixture(state);

    // 1 — Activate the incumbent and test the candidate graph.
    expect(await deploy(begin)).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment(commit),
      }),
    ).toMatchObject({
      outcome: 'activated',
    });
    // Both proposed releases are new. Without the pending subscription edge,
    // the same authored return candidate must pass preflight.
    expect(
      await deploy({
        action: 'inspect',
        spec: cycleBegin.spec,
        modules: cycleBegin.modules,
      }),
    ).toMatchObject({ status: 'inspected' });
    const storage = readRepoStorage(state.storage);
    const servingBefore = await deploy({ action: 'read' });
    expect(
      await deploy({ action: 'inspect', spec: cyclic, modules: mixedModules }),
    ).toMatchObject({
      status: 'incompatible',
      reason: cycle,
    });
    expect((await repo.preflightDeployment(cyclic)).result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'system-spec-invalid',
        message: cycle,
      },
    });
    expect(readRepoStorage(state.storage)).toEqual(storage);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);

    // 2 — Use a pending attempt to close the mixed dependency cycle.
    // Neither declaration forms a cycle alone. The pending attempt supplies the
    // subscription edge; the next candidate supplies the authored return edge.
    expect(
      await deploy({
        ...begin,
        ...pendingAttempt,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        spec: pendingSpec,
        modules: mixedModules,
      }),
    ).toMatchObject({ status: 'ready' });
    const withPending = readRepoStorage(state.storage);
    expect(
      await deploy({
        action: 'inspect',
        spec: mismatchedPin,
        modules: [
          ...mixedModules,
          { release: usersV3, buildSha256: 'f'.repeat(64) },
        ],
      }),
    ).toMatchObject({ status: 'inspected' });
    expect(
      await deploy({
        action: 'inspect',
        spec: readOnly,
        modules: mixedModules,
      }),
    ).toMatchObject({ status: 'incompatible', reason: cycle });
    expect(readRepoStorage(state.storage)).toEqual(withPending);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
    return servingBefore;
  });

  // 3 — Verify the refusal and serving catalog after eviction.
  await evictDurableObject(catalog);
  await runInDurableObject(catalog, async (_, state) => {
    const { repo, deploy } = hostedFixture(state);
    const withPending = readRepoStorage(state.storage);
    const alarm = await state.storage.getAlarm();
    expect(await deploy(cycleBegin)).toEqual({
      status: 'incompatible',
      reason: cycle,
    });
    expect(await deploy({ action: 'receipt', ...cycleAttempt })).toEqual({
      status: 'pending',
    });
    expect(readRepoStorage(state.storage)).toEqual(withPending);
    expect(await state.storage.getAlarm()).toBe(alarm);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
    expect(await deploy({ action: 'receipt', ...attempt })).toMatchObject({
      status: 'complete',
      outcome: 'activated',
      servingOrder: 1,
    });
    expect(
      await deploy({
        ...begin,
        ...pendingAttempt,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        spec: pendingSpec,
        modules: mixedModules,
      }),
    ).toEqual({ status: 'ready' });
    expect((await repo.getExecutableOwnerSpec(users)).result).toMatchObject({
      _tag: 'Success',
      success: { hash: spec.hash },
    });
  });

  const publisher = system.services.users.releases[1];

  // 4 — Exercise the serving publisher after the refused deployment.
  const api = getNativeSystemApi(systemId);
  const read = api.executeServiceQuery({
    ...users,
    query: makeQueryDbVersion(publisher).findMany(publisher.models.profile),
  });
  expect(await Effect.runPromise(read)).toEqual([]);
  expect(
    await Effect.runPromise(
      api.executeServiceCommand(publisher, {
        contractName: 'saveProfile',
        payload: { userId: 'alice', organizationId: 'acme', username: 'Alice' },
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(await Effect.runPromise(read)).toMatchObject([{ username: 'Alice' }]);
});

/**
 * 1. Activate the incumbent and prepare a valid candidate.
 * 2. Change the graph while acceptance arms recovery.
 * 3. Omit the retained release and verify that its executable dependency still applies.
 */
it('rechecks a changed dependency graph at guarded hosted acceptance and keeps omitted releases executable', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const { aggregateV3, mixedModules, pendingSpec, readOnly, cycle } =
    mixedDependencyCandidates();
  const pendingAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const returnAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
  const expectedOrders = { expectedServingOrder: 1, expectedCatalogOrder: 1 };
  const pendingBegin = {
    ...begin,
    ...pendingAttempt,
    ...expectedOrders,
    spec: pendingSpec,
    modules: mixedModules,
  };
  const returnBegin = {
    ...begin,
    ...returnAttempt,
    ...expectedOrders,
    spec: readOnly,
    modules: mixedModules,
  };
  const candidatePins = [
    ...pins,
    ...mixedModules.slice(modules.length).map(makeFixturePin),
  ];
  const pendingCommit = {
    action: 'commit',
    ...pendingAttempt,
    pins: candidatePins,
  };

  await runInDurableObject(catalog, async (_, state) => {
    const { repo, deploy, alarm, catalogFixture } = hostedFixture(state);

    // 1 — Activate the incumbent and prepare a valid candidate.
    expect(await deploy(begin)).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment(commit),
      }),
    ).toMatchObject({
      outcome: 'activated',
    });
    expect(await deploy(pendingBegin)).toEqual({ status: 'ready' });
    expect(
      await deploy({
        action: 'inspect',
        spec: pendingSpec,
        modules: mixedModules,
      }),
    ).toMatchObject({ status: 'inspected' });

    const servingBefore = await deploy({ action: 'read' });
    const returnKey = pendingHostedAttemptPrefix + returnAttempt.attemptId;
    let injected: ReturnType<typeof readRepoStorage> | undefined;

    // 2 — Change the graph while acceptance arms recovery.
    // Inject a separately valid pending declaration while the acceptance gate
    // arms recovery. The earlier checks have already seen the acyclic graph.
    alarm.mockImplementationOnce(async () => {
      state.storage.kv.put(returnKey, returnBegin);
      injected = readRepoStorage(state.storage);
    });
    await expect(deploy(pendingCommit)).rejects.toThrow(cycle);
    expect(alarm).toHaveBeenCalledTimes(1);
    expect(state.storage.kv.get(returnKey)).toEqual(returnBegin);
    expect(readRepoStorage(state.storage)).toEqual(injected);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
    expect(await deploy({ action: 'receipt', ...pendingAttempt })).toEqual({
      status: 'pending',
    });

    // The injected declaration has a pending identity. Its exact retry settles
    // through the ordinary failure receipt and releases its dependency edge.
    const refused = await deploy(returnBegin);
    expect(refused).toMatchObject({
      status: 'complete',
      outcome: 'failed',
      reason: cycle,
    });
    expect(await deploy({ action: 'receipt', ...returnAttempt })).toEqual(
      refused,
    );
    expect(await deploy(returnBegin)).toEqual(refused);

    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment(pendingCommit),
      }),
    ).toMatchObject({ outcome: 'activated', servingOrder: 2 });

    // 3 — Omit the retained release and verify that its executable dependency still applies.
    const omitAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
    expect(
      await deploy({
        ...begin,
        ...omitAttempt,
        expectedServingOrder: 2,
        expectedCatalogOrder: 2,
      }),
    ).toEqual({ status: 'ready' });
    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment({ ...commit, ...omitAttempt }),
      }),
    ).toMatchObject({ outcome: 'activated', servingOrder: 4 });
    expect(
      (await repo.getExecutableOwnerSpec(aggregateV3)).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { hash: pendingSpec.hash },
    });
    const omitted = await deploy({ action: 'read' });
    expect(omitted).toMatchObject({
      specHash: spec.hash,
      pins,
      servingOrder: 4,
    });
    const physical = readRepoStorage(state.storage);
    expect(
      await deploy({
        action: 'inspect',
        spec: readOnly,
        modules: mixedModules,
      }),
    ).toEqual({
      status: 'incompatible',
      reason: cycle,
    });
    const refusedAttempt = {
      attemptId: crypto.randomUUID(),
      acceptanceOrder: 5,
    };
    const alarmBefore = await state.storage.getAlarm();
    expect(
      await deploy({
        ...returnBegin,
        ...refusedAttempt,
        expectedServingOrder: 4,
        expectedCatalogOrder: 3,
      }),
    ).toEqual({ status: 'incompatible', reason: cycle });
    expect(await deploy({ action: 'receipt', ...refusedAttempt })).toEqual({
      status: 'pending',
    });
    expect(await state.storage.getAlarm()).toBe(alarmBefore);
    expect(readRepoStorage(state.storage)).toEqual(physical);
    expect(await deploy({ action: 'read' })).toEqual(omitted);
  });
});

/**
 * 1. Activate the publisher without its proposed consumer.
 * 2. Retire the exact publisher.
 * 3. Verify rejection and no durable changes across both preflight paths.
 */
it('refuses a fresh hosted begin that pins a retired publisher before recording the attempt', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const { mixedModules, pendingSpec } = mixedDependencyCandidates();
  const retiredPublisher = { ...users, serviceVersion: 2 };
  const servingBody = { ...spec, services: pendingSpec.services };
  const serving = { ...servingBody, hash: hashSystemSpec(servingBody) };
  const servingModules = mixedModules.filter(
    ({ release }) =>
      !('aggregateName' in release && release.aggregateVersion === 3),
  );
  const servingPins = servingModules.map(makeFixturePin);
  const refusedAttempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const candidate = { spec: pendingSpec, modules: mixedModules };
  const reason =
    'Aggregate organization@3.memberProfilePublisher requires retired Service users@2 (subscription).';

  await runInDurableObject(catalog, async (_, state) => {
    const { repo, deploy, catalogFixture } = hostedFixture(state);

    // 1 — Activate the publisher without its proposed consumer.
    expect(
      await deploy({ ...begin, spec: serving, modules: servingModules }),
    ).toEqual({
      status: 'ready',
    });
    expect(
      await hostedDeployment({
        ...catalogFixture,
        command: decodeHostedDeployment({ ...commit, pins: servingPins }),
      }),
    ).toMatchObject({ outcome: 'activated' });
    expect(await deploy({ action: 'inspect', ...candidate })).toMatchObject({
      status: 'inspected',
    });

    // 2 — Retire the exact publisher.
    expect((await repo.retireRelease(retiredPublisher)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release: retiredPublisher },
    });

    // 3 — Verify rejection and no durable changes across both preflight paths.
    const physical = readRepoStorage(state.storage);
    const alarm = await state.storage.getAlarm();
    const servingBefore = await deploy({ action: 'read' });
    expect(
      (await repo.preflightDeployment(candidate.spec)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'owner-release-retired',
        message: reason,
        extra: {
          status: 'dependency',
          source: { ...organization, aggregateVersion: 3 },
          caller: 'memberProfilePublisher',
          binding: 'subscription',
          release: retiredPublisher,
        },
      },
    });
    expect(await deploy({ action: 'inspect', ...candidate })).toEqual({
      status: 'incompatible',
      reason,
    });
    const result = await deploy({
      ...begin,
      ...refusedAttempt,
      ...candidate,
      expectedServingOrder: 1,
      expectedCatalogOrder: 1,
    });
    const receipt = await deploy({ action: 'receipt', ...refusedAttempt });
    expect({ result, receipt }).toEqual({
      result: { status: 'incompatible', reason },
      receipt: { status: 'pending' },
    });
    expect(readRepoStorage(state.storage)).toEqual(physical);
    expect(await state.storage.getAlarm()).toBe(alarm);
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
  });
});

/**
 * 1. Capture the cold catalog and verify the acyclic controls.
 * 2. Refuse the subscription cycle without provisioning storage.
 */
it('refuses a pure subscription cycle on a cold SystemRepo before provisioning storage', async () => {
  const aggregates = {
    organization: {
      releases: {
        2: directoryOrganizationV2,
        3: subscribedDirectoryOrganizationV3,
      },
    },
  };
  const cyclic = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates,
      services: { users: { releases: { 1: subscribedUsersV1 } } },
    }),
  });
  const acyclic = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates,
      services: { users: { releases: { 1: versionPinnedUsersV1 } } },
    }),
  });
  const incumbent = spec.aggregates.organization!;
  const authoredBody = {
    ...spec,
    aggregates: {
      organization: {
        ...incumbent,
        releases: {
          1: {
            ...incumbent.releases[1]!,
            aggregateApiGrants: [{ ...branch, methods: ['profiles'] as const }],
          },
          2: {
            ...incumbent.releases[2]!,
            aggregateApiGrants: [
              { ...organization, methods: ['profiles'] as const },
            ],
          },
        },
      },
    },
  };
  const authoredCycle = { ...authoredBody, hash: hashSystemSpec(authoredBody) };
  const candidateModules = [
    modules[0],
    modules[1],
    {
      release: { ...organization, aggregateVersion: 3 },
      buildSha256: 'c'.repeat(64),
    },
  ];
  const reason =
    'Executable release dependency cycle: Aggregate organization@3 -[subscription]-> Service users@1 -[subscription]-> Aggregate organization@3.';
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (_, state) => {
    const { repo, deploy } = hostedFixture(state);
    const readPhysical = () => ({
      schema: state.storage.sql
        .exec('SELECT sql FROM sqlite_schema ORDER BY name')
        .toArray(),
      changes: state.storage.sql.exec('SELECT total_changes()').one(),
      markers: Array.from(state.storage.kv.list()),
    });

    // 1 — Capture the cold catalog and verify the acyclic controls.
    const physicalBefore = readPhysical();
    const alarmBefore = await state.storage.getAlarm();
    expect(physicalBefore.schema).toEqual([]);
    const servingBefore = await deploy({ action: 'read' });

    expect((await repo.preflightDeployment(acyclic)).result).toMatchObject({
      _tag: 'Success',
    });
    expect(
      await deploy({
        action: 'inspect',
        spec: acyclic,
        modules: candidateModules,
      }),
    ).toMatchObject({ status: 'inspected' });

    // The two Organization releases read each other. Their subscriptions lead
    // to Users, whose declaration has no return edge to either Organization.
    expect(
      await deploy({
        action: 'inspect',
        spec: authoredCycle,
        modules,
      }),
    ).toMatchObject({ status: 'inspected' });

    // 2 — Refuse the subscription cycle without provisioning storage.
    expect((await repo.preflightDeployment(cyclic)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid', message: reason },
    });
    const request = { spec: cyclic, modules: candidateModules };
    expect(await deploy({ action: 'inspect', ...request })).toEqual({
      status: 'incompatible',
      reason,
    });
    expect(await deploy({ ...begin, ...request })).toEqual({
      status: 'incompatible',
      reason,
    });
    expect(await deploy({ action: 'receipt', ...attempt })).toEqual({
      status: 'pending',
    });
    expect(await deploy({ action: 'read' })).toEqual(servingBefore);
    expect(readPhysical()).toEqual(physicalBefore);
    expect(await state.storage.getAlarm()).toBe(alarmBefore);
  });
});
