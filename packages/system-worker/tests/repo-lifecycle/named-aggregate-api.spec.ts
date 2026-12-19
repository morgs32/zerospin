import { expect, it } from '@effect/vitest';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { bindAggregateApiReads } from '@zerospin/core/contracts/aggregateApiDependencies';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { makeReleaseApi } from '@zerospin/owner-release-worker/makeReleaseApi';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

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
          2: { sessionAccess: { aggregateApis: { directory: provider } } },
        },
      },
    },
    organization: { releases: { 1: { apiMethods: ['accessSince'] } } },
  },
};
const getByName =
  vi.fn<(name: string) => Pick<IAggregateVersionRepo, 'getReleaseApi'>>();
const registration = {
  result: { _tag: 'Success', success: undefined },
  telemetry: emptyTelemetryBatch(),
};
const registerReleaseUse = vi.fn(async () => registration);
const releaseReleaseUse = vi.fn(async () => registration);
const router = vi.fn(
  InstanceRouter.prototype.getNamedAggregateApi.bind({
    ctx: { props: caller },
  }),
);
Object.assign(env, {
  INSTANCE_ROUTER: { getNamedAggregateApi: router },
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

it('rejects a different caller, Actor, alias or release before opening a provider', async () => {
  getByName.mockClear();
  const address = {
    caller,
    actorName: 'web',
    callback: 'sessionAccess',
    alias: 'directory',
    ...provider,
    aggregateId: 'team',
  } as const;
  for (const change of [
    { caller: { ...caller, aggregateVersion: 2 } },
    { actorName: 'auditor' },
    { alias: 'unlisted' },
    { aggregateVersion: 2 },
  ]) {
    await expect(router({ ...address, ...change })).rejects.toThrow(
      /bound release|not granted/,
    );
  }
  expect(getByName).not.toHaveBeenCalled();
});

// 1. Bind locally and read the initial grant. 2. Finalize only revocation.
// 3. Contrast ordinary and finalized reads. 4. Distinguish refusal from outage.
it.effect(
  'pins each named read through finalized replay and never runs pending work',
  () =>
    Effect.gen(function* () {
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
      let cursor = 0;
      let available = true;
      const catchup = Effect.gen(function* () {
        expect(registerReleaseUse.mock.calls.length).toBe(
          releaseReleaseUse.mock.calls.length + 1,
        );
        if (!available) return yield* Effect.fail('provider offline');
        const page = yield* readReplayPage(db, { afterIndex: cursor }, key);
        cursor = page.rows.at(-1)?.index ?? cursor;
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: () => Effect.die('unexpected compaction'),
        }),
      );
      const refusal = makeZerospinError('membership-read-refused');
      const accessSince = vi.fn((userId: string) =>
        userId === 'refused'
          ? Effect.fail(refusal)
          : Effect.succeed(
              userId === 'bob' && cursor === 0 ? new Date(42) : null,
            ),
      );
      const organization = makeAggregateRelease(
        { name: 'organization' },
        {
          version: 1,
          actors: {},
          api: {
            accessSince: {
              input: Schema.Struct({ userId: Schema.String }),
              execute: (_db, { userId }) => accessSince(userId),
            },
          },
        },
      );
      const props = {
        pinnedReads,
        db,
        release: organization,
        storage: {
          transactionSync: <T>(read: () => T) =>
            db.transaction(() => ({ value: read() })).value,
        },
      };
      const getReleaseApi = vi.fn<IAggregateVersionRepo['getReleaseApi']>(
        methods => makeReleaseApi({ ...props, methods, catchup }),
      );
      getByName.mockReturnValue({ getReleaseApi });
      // 1. No lookup until the method Effect runs.
      router.mockClear();
      const api = bindAggregateApiReads(
        { directory: organization },
        readAggregateApi(web),
      );
      const read = api.directory!('team').accessSince!({ userId: 'bob' });
      expect(router).not.toHaveBeenCalled();
      expect(yield* read).toEqual(new Date(42));
      expect(getByName).toHaveBeenCalledWith(
        'avr_sys_instance/team/organization/1',
      );
      expect(getReleaseApi).toHaveBeenCalledWith(['accessSince'], 'finalized');

      // 2. Leave the regrant admitted with no outcome.
      const [revoke, regrant] = db.transaction(tx =>
        ['revoke', 'regrant'].map(commandName =>
          Effect.runSync(
            appendAggregateCommand(tx, {
              kind: 'system',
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
              result: { _tag: 'Success', success: null },
              finalizedAt: new Date(50),
            },
            dispositionChainHash: 'a'.repeat(64),
            operations: [],
          },
        ],
        key,
      );

      // 3. Only the named read catches up the active materialization.
      const ordinary = makeReleaseApi(props);
      expect(
        yield* Effect.promise(() => ordinary.accessSince!({ userId: 'bob' })),
      ).toEqual({
        result: { _tag: 'Success', success: new Date(42) },
      });
      // The colocated lookup must enforce the same declaration and freshness.
      const instanceRouter = env.INSTANCE_ROUTER;
      Object.assign(env, { INSTANCE_ROUTER: undefined });
      try {
        expect(yield* read).toBeNull();
      } finally {
        Object.assign(env, { INSTANCE_ROUTER: instanceRouter });
      }
      expect(cursor).toBe(1);
      expect(
        db.select().from(aggregateChainDbConfig.schema.commands).all(),
      ).toContainEqual(
        expect.objectContaining({ id: regrant!.id, outcome: null }),
      );

      // 4. A returned refusal and a rejected call can carry the same Error.
      const refused = api.directory!('team').accessSince!({
        userId: 'refused',
      });
      expect(yield* Effect.exit(refused)).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ _tag: 'Fail', error: { code: refusal.code } }] },
      });
      router.mockRejectedValueOnce(refusal);
      expect(yield* Effect.exit(read)).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'aggregate-api-read-failed' } },
          ],
        },
      });

      // A failed catch-up must release the pin without evaluating the method.
      available = false;
      expect(yield* Effect.exit(read)).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'aggregate-api-read-failed' } },
          ],
        },
      });
      expect(accessSince).toHaveBeenCalledTimes(4);
      expect(getReleaseApi).toHaveBeenLastCalledWith(
        ['accessSince'],
        'finalized',
      );
      expect(releaseReleaseUse).toHaveBeenCalledTimes(5);
    }),
);
