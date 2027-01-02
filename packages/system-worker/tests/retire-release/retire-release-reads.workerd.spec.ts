import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import * as aggregateQuery from '@zerospin/owner-release-worker/AggregateVersionRepo/executeAggregateQuery/executeAggregateQuery';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { accountV1 } from '../aggregate-time/accountV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { system } from './system.ts';

it('retains overlapping reads and fences a delayed idle reply after AggregateVersionRepo restarts', async () => {
  const catalog = () => env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog().registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  const repoName = `avr_${getInstanceSystemId()}/acc_read_restart/account/1`;
  const repo = env.AGGREGATE_VERSION_REPO.getByName(repoName);
  const owner = {
    release,
    repoName,
    repoType: 'AggregateVersionRepo',
    durableObjectId: repo.id.toString(),
  } as const;
  const db = makeQueryDbVersion({ models: accountV1.models });
  const query = prepareReadQuery(db.findMany(reservationV1)).request;
  const execute = aggregateQuery.executeAggregateQuery;
  const complete = Promise.withResolvers<void>();
  using queries = vi
    .spyOn(aggregateQuery, 'executeAggregateQuery')
    .mockReturnValueOnce(Effect.never)
    .mockImplementationOnce(props =>
      Effect.promise(() => complete.promise).pipe(
        Effect.andThen(execute(props)),
      ),
    );
  const interrupted = runInDurableObject(
    env.AGGREGATE_VERSION_REPO.getByName(repoName),
    instance => instance.executeAggregateQuery(query),
  );
  const rejected = expect(interrupted).rejects.toThrow();
  await expect.poll(() => queries.mock.calls.length).toBe(1);
  const overlapping = runInDurableObject(
    env.AGGREGATE_VERSION_REPO.getByName(repoName),
    instance => instance.executeAggregateQuery(query),
  );
  await expect.poll(() => queries.mock.calls.length).toBe(2);
  const reads = (count: number) => [{ method: 'executeAggregateQuery', count }];
  const activeRead = { ...owner, status: 'active', reads: reads(1) };
  let registrationId: string;
  try {
    const { result } = await catalog().reconcileReleaseUse(release);
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    const decision = result.success;
    expect(decision).toEqual([
      {
        ...activeRead,
        registrationId: expect.any(String),
        reads: reads(2),
      },
    ]);
    const live = decision[0];
    if (!live || !('registrationId' in live)) {
      expect.fail('Expected the live read registration');
    }
    registrationId = live.registrationId;
  } finally {
    complete.resolve();
  }
  expect(await overlapping).toMatchObject({ result: { _tag: 'Success' } });
  const previous = { ...owner, registrationId };
  expect((await catalog().reconcileReleaseUse(release)).result).toEqual({
    _tag: 'Success',
    success: [{ ...activeRead, registrationId }],
  });

  const inspect = AggregateVersionRepo.prototype.inspectPinnedReads;
  using inspection = vi
    .spyOn(AggregateVersionRepo.prototype, 'inspectPinnedReads')
    .mockRejectedValueOnce(new Error('AggregateVersionRepo unavailable'));
  expect((await catalog().reconcileReleaseUse(release)).result).toEqual({
    _tag: 'Success',
    success: [{ ...previous, status: 'unreachable' }],
  });
  await expect(
    runInDurableObject(repo, (_instance, state) =>
      state.abort('Interrupted Aggregate read'),
    ),
  ).rejects.toThrow();
  await rejected;

  let inspectedIdle = false;
  const reply = Promise.withResolvers<void>();
  inspection.mockImplementationOnce(
    async function (this: AggregateVersionRepo, id) {
      const result = await inspect.call(this, id);
      inspectedIdle =
        result.result._tag === 'Success' &&
        result.result.success.reads.length === 0;
      await reply.promise;
      return result;
    },
  );
  const finishRetry = Promise.withResolvers<void>();
  queries.mockImplementationOnce(props =>
    Effect.promise(() => finishRetry.promise).pipe(
      Effect.andThen(execute(props)),
    ),
  );
  const retirement = catalog().reconcileReleaseUse(release);
  await expect.poll(() => inspectedIdle).toBe(true);
  const restarted = env.AGGREGATE_VERSION_REPO.getByName(repoName);
  const retried = runInDurableObject(restarted, instance =>
    instance.executeAggregateQuery(query),
  );
  try {
    await expect.poll(() => queries.mock.calls.length).toBe(3);
    reply.resolve();
    const active = {
      _tag: 'Success',
      success: [
        {
          ...activeRead,
          registrationId: expect.not.stringMatching(registrationId),
        },
      ],
    };
    expect((await retirement).result).toEqual({ _tag: 'Success', success: [] });
    expect((await catalog().releaseReleaseUse(previous)).result._tag).toBe(
      'Success',
    );
    expect((await catalog().reconcileReleaseUse(release)).result).toEqual(
      active,
    );
  } finally {
    reply.resolve();
    finishRetry.resolve();
  }
  expect(await retried).toMatchObject({ result: { _tag: 'Success' } });
  expect((await activateReleaseRetirements([release]))._tag).toBe('Success');
  await expect
    .poll(async () => (await catalog().retireReleases([release])).result, {
      timeout: 5_000,
    })
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  const denied = await runInDurableObject(restarted, instance =>
    instance.executeAggregateQuery(query),
  );
  expect(denied).toMatchObject({
    result: { _tag: 'Failure', failure: { code: 'owner-release-retired' } },
  });
  expect(queries).toHaveBeenCalledTimes(3);
}, 20_000);
