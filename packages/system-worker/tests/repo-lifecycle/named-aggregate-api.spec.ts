import { expect, it } from '@effect/vitest';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { bindAggregateApiReads } from '@zerospin/core/contracts/aggregateApiDependencies';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { readReleaseApi } from '@zerospin/owner-release-worker/readReleaseApi';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { beforeEach, describe, vi } from 'vitest';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { readReplayPage } from '../../src/AggregateChain/readReplayPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import { readAggregateApi } from '../../src/AggregateVersionRepo/readAggregateApi.ts';
import type { IAggregateVersionRepo } from '../../src/AggregateVersionRepo/types.ts';
import { InstanceRouter } from '../../src/InstanceRouter.ts';
import { AggregateVersionChains } from '../../src/repoServices/AggregateVersionChains.ts';
import { makePinnedReads } from '../../src/SystemRepo/releaseUse/makePinnedReads.ts';

vi.mock('cloudflare:workers', () => ({
  env: {},
  RpcTarget: class {
    [Symbol.dispose] = vi.fn();
  },
  WorkerEntrypoint: class {},
}));

const caller = { aggregateName: 'mailbox', aggregateVersion: 1 };
const provider = { aggregateName: 'organization', aggregateVersion: 1 };
const web = { ...caller, actorName: 'web' };
const accepted = {
  aggregates: {
    mailbox: {
      releases: { 1: { actors: { web: 2 } } },
      actorVersions: {
        web: {
          2: { authorize: { aggregateApis: { directory: provider } } },
        },
      },
    },
    organization: { releases: { 1: { apiMethods: ['isMember'] } } },
  },
};
const getByName =
  vi.fn<(name: string) => Pick<IAggregateVersionRepo, 'readReleaseApi'>>();
const registration = {
  result: { _tag: 'Success', success: undefined },
  telemetry: emptyTelemetryBatch(),
};
const registerReleaseUse = vi.fn(async () => registration);
const releaseReleaseUse = vi.fn(async () => registration);
const router = vi.fn(
  InstanceRouter.prototype.readNamedAggregateApi.bind({
    ctx: { props: caller },
  }),
);
Object.assign(env, {
  INSTANCE_ROUTER: { readNamedAggregateApi: router },
  AGGREGATE_VERSION_REPO: { getByName },
  ZEROSPIN_HOSTED_DEPLOYMENT_KEY: 'instance',
  SYSTEM_REPO: {
    idFromName: () => 'instance',
    getByName: () => ({
      registerReleaseUse,
      releaseReleaseUse,
      getAcceptedSystemSpec: async () => ({
        result: { _tag: 'Success', success: accepted },
        telemetry: emptyTelemetryBatch(),
      }),
    }),
  },
});

beforeEach(() => {
  vi.clearAllMocks();
});
const wrongCaller =
  'Named Aggregate API caller does not match the bound release';
const denied = 'Named Aggregate API read not granted to this callback';
const address = {
  caller,
  actorName: 'web',
  callback: 'authorize',
  alias: 'directory',
  ...provider,
  aggregateId: 'team',
} as const;
it.each([
  ['caller name', { caller: provider }, wrongCaller],
  [
    'caller version',
    { caller: { ...caller, aggregateVersion: 2 } },
    wrongCaller,
  ],
  ['Actor', { actorName: 'auditor' }, denied],
  ['alias', { alias: 'unlisted' }, denied],
  ['provider name', { aggregateName: 'mailbox' }, denied],
  ['provider version', { aggregateVersion: 2 }, denied],
] as const)(
  'refuses an unbound %s before opening a provider',
  async (_, change, reason) => {
    await expect(
      router({ ...address, ...change }, 'isMember', { userId: 'bob' }),
    ).rejects.toThrow(reason);
    expect(getByName).not.toHaveBeenCalled();
    expect(registerReleaseUse).not.toHaveBeenCalled();
  },
);

it('rejects malformed named reads before opening a provider', async () => {
  await expect(router(address, '', {})).rejects.toMatchObject({
    code: 'release-api-address-invalid',
  });
  expect(getByName).not.toHaveBeenCalled();
  expect(registerReleaseUse).not.toHaveBeenCalled();
});

it('refuses a Service caller before opening a provider', async () => {
  const service = InstanceRouter.prototype.readNamedAggregateApi.bind({
    ctx: { props: { serviceName: 'mailbox', serviceVersion: 1 } },
  });
  await expect(service(address, 'isMember', { userId: 'bob' })).rejects.toThrow(
    wrongCaller,
  );
  expect(getByName).not.toHaveBeenCalled();
});

it('refuses an undeclared method before opening a provider', async () => {
  await expect(router(address, 'getMembers', {})).rejects.toThrow(denied);
  expect(getByName).not.toHaveBeenCalled();
  expect(registerReleaseUse).not.toHaveBeenCalled();
});

const membership = Effect.gen(function* () {
  const db = yield* makeProvisionedInMemorySqljsDb({
    dbConfig: aggregateChainDbConfig,
  });
  const key = {
    systemId: 'sys_instance',
    ...provider,
    aggregateId: 'team',
  };
  db.insert(aggregateChainDbConfig.schema.commandProgress)
    .values({
      singleton: 1,
      aggregateName: key.aggregateName,
      admittedThroughIndex: 0,
      finalizedThroughIndex: 0,
      compactedThroughIndex: 0,
    })
    .run();
  const pinnedReads = makePinnedReads({
    durableObjectId: 'team',
    repoName: 'organization',
    repoType: 'AggregateVersionRepo',
    release: provider,
  });
  const replay = { cursor: 0, available: true, pinned: [] as boolean[] };
  const catchup = Effect.gen(function* () {
    replay.pinned.push(
      registerReleaseUse.mock.calls.length ===
        releaseReleaseUse.mock.calls.length + 1,
    );
    if (!replay.available) return yield* Effect.fail('provider offline');
    const page = yield* readReplayPage(db, { afterIndex: replay.cursor }, key);
    replay.cursor = page.rows.at(-1)?.index ?? replay.cursor;
  }).pipe(
    Effect.provideService(AggregateVersionChains, {
      getRepo: () => Effect.die('unexpected compaction'),
    }),
  );
  const refusal = makeZerospinError('membership-read-refused');
  const isMember = vi.fn((userId: string) =>
    userId === 'refused'
      ? Effect.fail(refusal)
      : Effect.succeed(userId === 'bob' && replay.cursor === 0),
  );
  const organization = makeAggregate({
    definition: { name: 'organization' },
    version: 1,
    actors: {},
    api: {
      isMember: {
        input: Schema.Struct({ userId: Schema.String }),
        execute: (_db, { userId }) => isMember(userId),
      },
    },
  });
  const props = {
    activate: vi.fn(() => Promise.resolve()),
    pinnedReads,
    db,
    release: organization,
    storage: {
      transactionSync: <T>(read: () => T) =>
        db.transaction(() => ({ value: read() })).value,
    },
  };
  const read = vi.fn<IAggregateVersionRepo['readReleaseApi']>(
    (method, input, freshness) =>
      readReleaseApi({
        ...props,
        name: method,
        input,
        catchup: freshness === 'finalized' ? catchup : undefined,
      }),
  );
  getByName.mockReturnValue({ readReleaseApi: read });
  const api = bindAggregateApiReads(
    { directory: organization },
    readAggregateApi(web),
  );
  return { replay, db, key, props, readProvider: read, isMember, refusal, api };
});
describe('Named Aggregate reads', () => {
  it.effect(
    'pins named reads through finalized replay and never runs pending work',
    () =>
      Effect.gen(function* () {
        const { replay, db, key, props, readProvider, api } = yield* membership;
        const read = api.directory!('team').isMember!({ userId: 'bob' });
        expect(router).not.toHaveBeenCalled();
        expect(yield* read).toEqual({ _tag: 'Success', success: true });
        expect(getByName).toHaveBeenCalledWith(
          'avr_sys_instance/team/organization/1',
        );
        expect(readProvider).toHaveBeenCalledWith(
          'isMember',
          { userId: 'bob' },
          'finalized',
        );

        // Leave the regrant admitted with no outcome.
        const [revoke, regrant] = db.transaction(tx =>
          ['revoke', 'regrant'].map(commandName =>
            Effect.runSync(
              appendAggregateCommand(tx, {
                origin: 'direct',
                aggregateId: key.aggregateId,
                aggregateName: key.aggregateName,
                aggregateVersion: 1,
                commandName,
                contractVersion: 1,
                payload: '{}',
              }),
            ),
          ),
        );
        recordOriginalCommandOutcomeTx(
          db,
          [1],
          [
            {
              ...revoke!,
              outcome: {
                _tag: 'Success',
                success: null,
                finalizedAt: new Date(50),
              },
              dispositionChainHash: 'a'.repeat(64),
              operations: [],
            },
          ],
          key,
        );

        // Only the named read catches up the active materialization.
        expect(
          yield* Effect.promise(() =>
            readReleaseApi({
              ...props,
              name: 'isMember',
              input: { userId: 'bob' },
            }),
          ),
        ).toEqual({
          _tag: 'Success',
          success: true,
        });
        // The colocated lookup must enforce the same declaration and freshness.
        const instanceRouter = env.INSTANCE_ROUTER;
        Object.assign(env, { INSTANCE_ROUTER: undefined });
        try {
          expect(yield* read).toEqual({ _tag: 'Success', success: false });
        } finally {
          Object.assign(env, { INSTANCE_ROUTER: instanceRouter });
        }
        expect(replay.cursor).toBe(1);
        expect(replay.pinned).toEqual([true, true]);
        expect(releaseReleaseUse).toHaveBeenCalledTimes(3);
        expect(
          db.select().from(aggregateChainDbConfig.schema.commands).all(),
        ).toContainEqual(
          expect.objectContaining({
            id: regrant!.id,
            disposition: null,
            result: null,
            finalizedAt: null,
          }),
        );
      }),
  );

  it.effect(
    'rejects malformed input before activating, pinning or reading the Aggregate',
    () =>
      Effect.gen(function* () {
        const { props, isMember } = yield* membership;
        yield* Effect.promise(() =>
          expect(
            readReleaseApi({
              ...props,
              name: 'isMember',
              input: { userId: 0 },
            }),
          ).rejects.toThrow(/userId/),
        );
        expect(props.activate).not.toHaveBeenCalled();
        expect(registerReleaseUse).not.toHaveBeenCalled();
        expect(isMember).not.toHaveBeenCalled();
      }),
  );

  it.effect('preserves a returned refusal and releases its pin', () =>
    Effect.gen(function* () {
      const { api, refusal } = yield* membership;
      const read = api.directory!('team').isMember!({ userId: 'refused' });
      expect(yield* read).toEqual({ _tag: 'Failure', failure: refusal });
      expect(releaseReleaseUse).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect('distinguishes a rejected RPC carrying the same refusal', () =>
    Effect.gen(function* () {
      const { api, refusal, isMember } = yield* membership;
      router.mockRejectedValueOnce(refusal);
      const read = api.directory!('team').isMember!({ userId: 'bob' });
      expect(yield* Effect.flip(read)).toMatchObject({
        code: 'aggregate-api-read-failed',
      });
      expect(isMember).not.toHaveBeenCalled();
      expect(registerReleaseUse).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    'releases the pin after failed catch-up without evaluating membership',
    () =>
      Effect.gen(function* () {
        const { api, isMember, replay, readProvider } = yield* membership;
        replay.available = false;
        const read = api.directory!('team').isMember!({ userId: 'bob' });
        expect(yield* Effect.flip(read)).toMatchObject({
          code: 'aggregate-api-read-failed',
        });
        expect(isMember).not.toHaveBeenCalled();
        expect(replay.pinned).toEqual([true]);
        expect(readProvider).toHaveBeenCalledWith(
          'isMember',
          { userId: 'bob' },
          'finalized',
        );
        expect(releaseReleaseUse).toHaveBeenCalledTimes(1);
      }),
  );
});
