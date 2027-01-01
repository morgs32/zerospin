import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterEach, assert, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Inspect durable catalog state without activating it. */
import { GatewayRequest } from '../../../../packages/system-worker/src/GatewayApi/GatewayRequest.ts';
import type { IOwnerReleaseWorkerBinding } from '../../../../packages/system-worker/src/ownerOperations/ownerReleaseWorkerBindings.ts';
import {
  ownerInitializationId,
  ownerStartupCheckpointPrefix,
  selectionReadinessKey,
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
 * 2. Replace the pending marker with a different accepted hash.
 * 3. In the same-hash schedule, finish a fresh attempt before releasing the original reply.
 * 4. Verify the stale refusal preserves the resulting durable state.
 */
it.each([
  { schedule: 'a different hash stays pending', finishFreshAttempt: false },
  { schedule: 'a fresh same-hash attempt completes', finishFreshAttempt: true },
])(
  'refuses stale owner replies when $schedule',
  async ({ finishFreshAttempt }) => {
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
      const pending = kv.get<IOwnerInitialization>(
        PENDING_OWNER_INITIALIZATION,
      );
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
      let remaining: IOwnerInitialization | undefined;
      try {
        await Promise.race([
          captured.promise,
          running.then(result =>
            expect.fail(
              `Initialization finished before the reply was held: ${JSON.stringify(result)}`,
            ),
          ),
        ]);

        // 2 — Replace the retained attempt while its successful reply is held.
        expect(kv.get(checkpoint)).toBeNull();
        expect(
          (await repo.registerSystemSpec({ spec: replacement })).result._tag,
        ).toBe('Success');
        const replacementPending = kv.get<IOwnerInitialization>(
          PENDING_OWNER_INITIALIZATION,
        );
        expect(replacementPending).toMatchObject({ hash: replacement.hash });
        assert(replacementPending?.localAttemptId);
        expect(replacementPending.localAttemptId).not.toBe(
          pending.localAttemptId,
        );
        remaining = replacementPending;
        expect(Array.from(kv.list({ prefix }))).toEqual([]);

        // 3 — The original hash requires a new identity and may finish independently.
        if (finishFreshAttempt) {
          expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
            'Success',
          );
          const fresh = kv.get<IOwnerInitialization>(
            PENDING_OWNER_INITIALIZATION,
          );
          assert(fresh?.localAttemptId);
          expect(fresh.hash).toBe(spec.hash);
          expect(fresh.localAttemptId).not.toBe(pending.localAttemptId);

          expect((await repo.initialize()).result).toMatchObject({
            _tag: 'Success',
            success: [],
          });
          expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
          expect(fresh.localAttemptId).not.toBe(
            replacementPending.localAttemptId,
          );
          remaining = undefined;
        }
      } finally {
        reply.resolve();
      }

      // 4 — Release the old reply and verify it cannot alter the replacement result.
      expect(await running).toMatchObject({
        result: {
          _tag: 'Failure',
          failure: { code: 'system-spec-not-accepted' },
        },
      });
      expect(kv.get(PENDING_OWNER_INITIALIZATION)).toEqual(remaining);
      expect(Array.from(kv.list({ prefix }))).toEqual([]);
    });
  },
  20_000,
);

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

/*
 * 1. Open the incumbent Users publisher before Acme exists.
 * 2. Interrupt fresh Acme initialization after its bound is captured.
 * 3. Advance Users and retry the original bound.
 * 4. Initialize again and verify a distinct attempt captures the newer position.
 */
it('reuses the interrupted bound but captures a new obligation for a fresh initialization at the same hash', async () => {
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (repo, { storage }) => {
      // 1 — Initialize Users before Acme exists so its authorized publisher can advance.
      deferAlarm(storage);
      const { kv } = storage;
      expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
      expect((await repo.initialize()).result).toMatchObject({
        _tag: 'Success',
        success: [],
      });
      expect(kv.get(selectionReadinessKey(usersRelease))).toBe('ready');

      // 2 — Hold the fresh Acme attempt after its publisher captures a fixed bound.
      expect(
        (
          await repo.registerAggregate({
            aggregateName: 'organization',
            aggregateId: 'acme',
          })
        ).result._tag,
      ).toBe('Success');
      let interruptedId: string | undefined;
      const owner = env[usersBinding];
      assert(owner);
      const waits: { id: string; through: number }[] = [];
      const routing = routeUsersPublisher({
        async subscribeServiceSelection(key, input) {
          const result = await owner.subscribeServiceSelection(key, input);
          if (
            interruptedId === undefined &&
            input.binding.aggregateId === 'acme' &&
            input.initializationId !== undefined
          ) {
            expect(result.result._tag).toBe('Success');
            interruptedId = input.initializationId;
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
      const pending = kv.get<IOwnerInitialization>(
        PENDING_OWNER_INITIALIZATION,
      );
      assert(pending?.localAttemptId);
      const initialId = ownerInitializationId(pending);
      const prefix = ownerStartupCheckpointPrefix(pending);
      expect(interruptedId).toBe(initialId);
      expect(kv.get(prefix + '["organization","acme"]')).toBeNull();

      // 3 — Advance the authorized Users publisher before retrying the original bound.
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

      // 4 — A fresh attempt at the same hash captures the newer source position.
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
 * 1. Register Acme and hold the first caller's enrollment reply.
 * 2. Dispatch the other caller while the same attempt remains pending.
 * 3. Complete the attempt once and use its published grant through the Gateway.
 */
it.each([{ leader: 'alarm' }, { leader: 'public initialize' }] as const)(
  'shares Acme startup when $leader leads',
  async ({ leader }) => {
    const catalog = exports.SystemRepo.getByName('system');
    const acme = {
      aggregateName: 'organization',
      aggregateVersion: 2,
      aggregateId: 'acme',
    };
    const zerospinSecretKey = env.ZEROSPIN_SECRET_KEY;
    assert(zerospinSecretKey);
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const api = await gateway.getSystemApi({ zerospinSecretKey });

    // 1 — Commit the local request before either initialization entry point runs.
    await runInDurableObject(catalog, (_, { storage }) => {
      deferAlarm(storage);
    });
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect(
      (
        await catalog.registerAggregate({
          aggregateName: acme.aggregateName,
          aggregateId: acme.aggregateId,
        })
      ).result._tag,
    ).toBe('Success');
    const state = () =>
      runInDurableObject(catalog, (_, { storage: { kv } }) => ({
        pending: kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION),
        instanceGrant: kv.get(selectionReadinessKey(acme, acme.aggregateId)),
      }));
    const original = await state();
    assert(original.pending?.localAttemptId);
    const hold = Promise.withResolvers<void>();
    let held = false;
    let enrollments = 0;
    const enroll = AggregateChain.prototype.enrollAggregateReleases;
    vi.spyOn(
      AggregateChain.prototype,
      'enrollAggregateReleases',
    ).mockImplementation(async function (this: AggregateChain) {
      if (this.key.aggregateId !== acme.aggregateId) return enroll.call(this);
      enrollments++;
      const result = await enroll.call(this);
      held = true;
      await hold.promise;
      return result;
    });
    let initialization: ReturnType<typeof api.initialize> | undefined;
    try {
      if (leader === 'alarm') {
        expect(await runDurableObjectAlarm(catalog)).toBe(true);
      } else {
        initialization = api.initialize({ args: [], traceContext: null });
      }
      await expect.poll(() => held).toBe(true);

      // 2 — Keep the grant closed while both entry points reach the same owner attempt.
      if (leader === 'alarm') {
        let retryPrepared = false;
        await runInDurableObject(catalog, repo => {
          const commit = repo.recoveryRegistry.commitWithRecovery;
          vi.spyOn(
            repo.recoveryRegistry,
            'commitWithRecovery',
          ).mockImplementation(transaction =>
            commit(transaction).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  retryPrepared = true;
                }),
              ),
            ),
          );
        });
        initialization = api.initialize({ args: [], traceContext: null });
        await expect.poll(() => retryPrepared).toBe(true);
      } else {
        expect(await runDurableObjectAlarm(catalog)).toBe(true);
      }
      expect(await state()).toEqual(original);
      await expect(
        gateway.getAggregateApi({ ...acme, zerospinSecretKey }),
      ).rejects.toThrow('owner-release-not-ready');

      // 3 — Both callers share the single enrollment and the actual app read opens.
      hold.resolve();
      assert(initialization);
      expect((await initialization).result).toMatchObject({ _tag: 'Success' });
      await expect
        .poll(state)
        .toEqual({ pending: undefined, instanceGrant: 'ready' });
      expect(enrollments).toBe(1);
      const app = await gateway.getAggregateApi({ ...acme, zerospinSecretKey });
      expect(await app.profiles!('all')).toEqual({
        _tag: 'Success',
        success: [],
      });
    } finally {
      hold.resolve();
      await initialization;
    }
  },
  20_000,
);
