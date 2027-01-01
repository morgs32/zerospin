import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Inspect durable catalog state without activating it. */
import type { IOwnerReleaseWorkerBinding } from '../../../../packages/system-worker/src/ownerOperations/ownerReleaseWorkerBindings.ts';
import {
  ownerInitializationId,
  ownerStartupCheckpointPrefix,
} from '../../../../packages/system-worker/src/SystemRepo/selectionReadiness.ts';
import {
  OwnerInitializationSchema,
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
} from '../../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts';
import { readRepoStorage } from '../../../../packages/system-worker/tests/repo-lifecycle/readRepoStorage.ts';
import { deferAlarm } from '../selection/deferAlarm.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { system } from './system.ts';

const spec = makeSystemSpec({ system });
const replacement = makeSystemSpec({
  system: { ...system, aggregates: { team: system.aggregates.team } },
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const local = { localAttemptId: 'a72aa343-5438-4a02-9d64-965005ef7051' };
const isOwnerInitialization = Schema.is(OwnerInitializationSchema);
const hosted = {
  attemptId: 'd3f706c7-23a1-5069-8925-d234cd48ec08',
  acceptanceOrder: 1,
  catalogOrder: 1,
  owners: null,
};

it('rejects orphaned owner initialization in a provisioned empty catalog without writes', async () => {
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (repo, { storage }) => {
      await repo.awaitStartup();
      const readCatalog = () => ({
        ...readRepoStorage(storage),
        accepted: storage.sql
          .exec('SELECT * FROM acceptedSystemSpecs')
          .toArray(),
        current: storage.sql.exec('SELECT * FROM currentSystemSpec').toArray(),
      });
      const empty = readCatalog();
      expect(empty).toMatchObject({ accepted: [], current: [] });
      expect((await repo.preflightDeployment(spec)).result).toMatchObject({
        _tag: 'Success',
        success: { acceptedOwnerReleases: [], incumbentSystemSpec: null },
      });
      expect(readCatalog()).toEqual(empty);

      storage.kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
        hash: spec.hash,
        ...local,
      });
      expect(
        isOwnerInitialization(storage.kv.get(PENDING_OWNER_INITIALIZATION)),
      ).toBe(true);
      const before = readCatalog();
      const refusal = {
        _tag: 'Failure',
        failure: {
          code: 'system-spec-invalid',
          message:
            'Pending owner initialization does not identify exactly one valid attempt for the current SystemSpec. Finish initialization on the serving deployment first.',
        },
      };
      expect((await repo.preflightDeployment(spec)).result).toMatchObject(
        refusal,
      );
      expect(readCatalog()).toEqual(before);
      expect((await repo.registerSystemSpec({ spec })).result).toMatchObject(
        refusal,
      );
      expect(readCatalog()).toEqual(before);
    },
  );
});

it.each([
  { name: 'missing', identity: {} },
  {
    name: 'conflicting',
    identity: { ...local, hosted },
  },
  { name: 'malformed local', identity: { localAttemptId: 'not-a-uuid' } },
  {
    name: 'malformed hosted',
    identity: { hosted: { ...hosted, attemptId: 'not-a-uuid' } },
  },
])(
  'rejects a $name retained identity before any catalog write',
  async ({ name, identity }) => {
    await runInDurableObject(
      exports.SystemRepo.getByName('system'),
      async (repo, { storage }) => {
        deferAlarm(storage);
        expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
          'Success',
        );
        const hash = spec.hash;
        if (name === 'conflicting') {
          expect(isOwnerInitialization({ hash, ...local })).toBe(true);
          expect(isOwnerInitialization({ hash, hosted })).toBe(true);
        }
        const pending = { hash, ...identity };
        expect(isOwnerInitialization(pending)).toBe(false);
        storage.kv.put(PENDING_OWNER_INITIALIZATION, pending);
        const before = readRepoStorage(storage);
        const refusal = {
          _tag: 'Failure',
          failure: {
            code: 'system-spec-invalid',
            message: expect.stringContaining('Pending owner initialization'),
          },
        };
        expect(
          (await repo.preflightDeployment(replacement)).result,
        ).toMatchObject(refusal);
        expect(readRepoStorage(storage)).toEqual(before);
        expect(
          (await repo.registerSystemSpec({ spec: replacement })).result,
        ).toMatchObject(refusal);
        expect(readRepoStorage(storage)).toEqual(before);
        expect((await repo.getAcceptedSystemSpec()).result).toMatchObject({
          _tag: 'Success',
          success: { hash: spec.hash },
        });
      },
    );
  },
);

it('removes only the superseded local attempt checkpoints when registering a replacement', async () => {
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (repo, { storage }) => {
      deferAlarm(storage);
      const { kv } = storage;
      expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
      const pending = kv.get<IOwnerInitialization>(
        PENDING_OWNER_INITIALIZATION,
      );
      assert(pending?.localAttemptId);
      // Seed the durable progress left after waking an owner and before verifying its selections.
      const interrupted =
        ownerStartupCheckpointPrefix(pending) + '["organization","acme"]';
      const unrelated =
        ownerStartupCheckpointPrefix({
          hash: spec.hash,
          localAttemptId: crypto.randomUUID(),
        }) + 'sentinel';
      kv.put(interrupted, null);
      kv.put(unrelated, []);
      expect(
        (await repo.registerSystemSpec({ spec: replacement })).result._tag,
      ).toBe('Success');
      expect(kv.get(interrupted)).toBeUndefined();
      expect(kv.get(unrelated)).toEqual([]);
      expect(kv.get(PENDING_OWNER_INITIALIZATION)).toMatchObject({
        hash: replacement.hash,
        localAttemptId: expect.not.stringMatching(pending.localAttemptId),
      });
    },
  );
});

/*
 * 1. Hold the initial local owner reply.
 * 2. Supersede it and register a fresh attempt at the original hash.
 * 3. Verify the fresh attempt finishes while the original reply is held.
 * 4. Release the stale reply and verify it cannot recreate cleared work.
 */
it('does not recreate old checkpoints after a successful owner RPC reply outlives local registration', async () => {
  // 1 — Hold a real owner reply while the initial local attempt is still pending.
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, async (repo, { storage }) => {
    deferAlarm(storage);
    const { kv } = storage;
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
    const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
    assert(pending?.localAttemptId);
    const prefix = ownerStartupCheckpointPrefix(pending);
    const originalAttemptId = ownerInitializationId(pending);
    const checkpoint = prefix + '["organization","acme"]';
    const owner = env[usersBinding];
    assert(owner);

    const captured = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    const subscribe: IOwnerReleaseWorkerBinding['subscribeServiceSelection'] =
      async (key, input) => {
        const result = await owner.subscribeServiceSelection(key, input);
        if (
          input.binding.aggregateId === 'acme' &&
          input.initializationId === originalAttemptId
        ) {
          expect(result.result._tag).toBe('Success');
          captured.resolve();
          await reply.promise;
        }
        return result;
      };
    const running = Promise.resolve(
      withEnv(
        routeUsersPublisher({ subscribeServiceSelection: subscribe }),
        () => repo.initialize(),
      ),
    );
    let replacementPending: IOwnerInitialization | undefined;
    try {
      await Promise.race([
        captured.promise,
        running.then(result =>
          expect.fail(
            `Initialization finished before the reply was held: ${JSON.stringify(result)}`,
          ),
        ),
      ]);
      // 2 — Supersede the request and return to the same spec with a fresh identity.
      expect(kv.get(checkpoint)).toBeNull();
      expect(
        (await repo.registerSystemSpec({ spec: replacement })).result._tag,
      ).toBe('Success');
      replacementPending = kv.get<IOwnerInitialization>(
        PENDING_OWNER_INITIALIZATION,
      );
      expect(replacementPending).toMatchObject({ hash: replacement.hash });
      expect(Array.from(kv.list({ prefix }))).toEqual([]);
      expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
      const fresh = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
      assert(fresh?.localAttemptId);
      expect(fresh.hash).toBe(spec.hash);
      expect(fresh.localAttemptId).not.toBe(pending.localAttemptId);

      // 3 — The fresh attempt finishes while the old reply is still outstanding.
      expect((await repo.initialize()).result).toMatchObject({
        _tag: 'Success',
        success: [],
      });
      expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
    } finally {
      reply.resolve();
    }
    // 4 — Release the old reply and check its refusal leaves the completed work intact.
    expect(await running).toMatchObject({
      result: {
        _tag: 'Failure',
        failure: { code: 'system-spec-not-accepted' },
      },
    });
    expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
    expect(Array.from(kv.list({ prefix }))).toEqual([]);
  });
}, 20_000);

const usersRelease = { serviceName: 'users', serviceVersion: 1 };
const usersBinding = getOwnerReleaseBindingName(usersRelease);

function routeUsersPublisher(
  methods: Partial<
    Pick<
      IOwnerReleaseWorkerBinding,
      'subscribeServiceSelection' | 'catchupServiceSelection'
    >
  >,
) {
  const owner = env[usersBinding];
  assert(owner);
  return {
    ...env,
    [usersBinding]: new Proxy(owner, {
      get(target, name) {
        if (
          name === 'subscribeServiceSelection' &&
          methods.subscribeServiceSelection
        ) {
          return methods.subscribeServiceSelection;
        }
        if (
          name === 'catchupServiceSelection' &&
          methods.catchupServiceSelection
        ) {
          return methods.catchupServiceSelection;
        }
        const method: unknown = Reflect.get(target, name);
        return typeof method === 'function'
          ? (...args: unknown[]) => Reflect.apply(method, target, args)
          : method;
      },
    }),
  };
}

it('reuses the interrupted bound but captures a new obligation for a fresh initialization at the same hash', async () => {
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (repo, { storage }) => {
      deferAlarm(storage);
      const { kv } = storage;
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
      const pending = kv.get<IOwnerInitialization>(
        PENDING_OWNER_INITIALIZATION,
      );
      assert(pending?.localAttemptId);
      const initialId = ownerInitializationId(pending);
      const prefix = ownerStartupCheckpointPrefix(pending);
      const owner = env[usersBinding];
      assert(owner);
      let interrupt = true;
      const waits: { id: string; through: number }[] = [];
      const routing = routeUsersPublisher({
        async subscribeServiceSelection(key, input) {
          const result = await owner.subscribeServiceSelection(key, input);
          if (interrupt && input.initializationId === initialId) {
            expect(result.result._tag).toBe('Success');
            interrupt = false;
            throw new Error('test startup interrupted after publisher capture');
          }
          return result;
        },
        async catchupServiceSelection(key, input, lifetime) {
          const result = await owner.catchupServiceSelection(
            key,
            input,
            lifetime,
          );
          if (
            input.initializationId !== undefined &&
            result.result._tag === 'Success'
          ) {
            waits.push({
              id: input.initializationId,
              through: result.result.success,
            });
          }
          return result;
        },
      });
      const initialize = () =>
        Promise.resolve(withEnv(routing, () => repo.initialize()));
      await expect(initialize()).rejects.toThrow(
        'test startup interrupted after publisher capture',
      );
      expect(kv.get(PENDING_OWNER_INITIALIZATION)).toEqual(pending);
      expect(kv.get(prefix + '["organization","acme"]')).toBeNull();

      const source = Effect.runSync(
        getServiceChain({
          key: { systemId: getInstanceSystemId(), ...usersRelease },
        }),
      );
      expect(
        (
          await source.executeDirectCommand({
            command: {
              ...usersRelease,
              origin: 'direct',
              commandName: 'saveProfiles',
              contractVersion: 1,
              payload: JSON.stringify({
                organizationId: 'acme',
                suffix: 'after-interruption',
              }),
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });

      expect(await initialize()).toMatchObject({ result: { _tag: 'Success' } });
      expect(waits).toEqual([{ id: initialId, through: 0 }]);
      expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
      expect(Array.from(kv.list({ prefix }))).toEqual([]);
      expect(await initialize()).toMatchObject({ result: { _tag: 'Success' } });
      expect(waits).toEqual([
        { id: initialId, through: 0 },
        { id: expect.any(String), through: 1 },
      ]);
      const fresh = waits[1]!;
      expect(fresh.id).not.toBe(initialId);
      expect(JSON.parse(fresh.id)).toMatchObject([
        'startup',
        pending.hash,
        expect.any(String),
        null,
      ]);
      expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
      expect(Array.from(kv.list({ prefix: 'selection-initialized/' }))).toEqual(
        [],
      );
    },
  );
}, 20_000);

/*
 * 1. Register a local catalog and hold Acme's enrollment reply during alarm recovery.
 * 2. Ask SystemRepo to initialize the same retained attempt.
 * 3. Verify the alarm and RPC use one enrollment and clear that attempt.
 */
it('joins local initialization to an in-flight recovery alarm for Acme', async () => {
  const catalog = exports.SystemRepo.getByName('system');

  // 1 — Commit the local initialization request before dispatching recovery.
  await runInDurableObject(catalog, (_, { storage }) => {
    deferAlarm(storage);
  });
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect(
    (
      await catalog.registerAggregate({
        aggregateName: 'organization',
        aggregateId: 'acme',
      })
    ).result._tag,
  ).toBe('Success');
  const pending = () =>
    runInDurableObject(catalog, (_, { storage: { kv } }) =>
      kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION),
    );
  expect(await pending()).toHaveProperty('localAttemptId');
  const hold = Promise.withResolvers<void>();
  let held = false;
  let enrollments = 0;
  const enroll = AggregateChain.prototype.enrollAggregateReleases;
  vi.spyOn(
    AggregateChain.prototype,
    'enrollAggregateReleases',
  ).mockImplementation(async function (this: AggregateChain) {
    if (this.key.aggregateId !== 'acme') return enroll.call(this);
    enrollments++;
    const result = await enroll.call(this);
    held = true;
    await hold.promise;
    return result;
  });
  try {
    expect(await runDurableObjectAlarm(catalog)).toBe(true);
    await expect.poll(() => held).toBe(true);

    // 2 — Observe the joining RPC arm recovery while the owner still waits.
    let retryPrepared = false;
    await runInDurableObject(catalog, repo => {
      const commit = repo.recoveryRegistry.commitWithRecovery;
      vi.spyOn(repo.recoveryRegistry, 'commitWithRecovery').mockImplementation(
        transaction =>
          commit(transaction).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                retryPrepared = true;
              }),
            ),
          ),
      );
    });
    const joining = catalog.initialize();
    await expect.poll(() => retryPrepared).toBe(true);
    await pending();

    // 3 — Both entry points complete without waking Acme again.
    hold.resolve();
    expect((await joining).result).toMatchObject({
      _tag: 'Success',
      success: [],
    });
    await expect.poll(pending).toBeUndefined();
    expect(enrollments).toBe(1);
  } finally {
    hold.resolve();
  }
}, 20_000);
