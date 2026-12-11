import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as aggregateQuery from '@zerospin/owner-release-worker/AggregateVersionRepo/executeAggregateQuery/executeAggregateQuery';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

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
  const retire = async () =>
    Effect.runPromise(readRpcEnvelope(await catalog().retireRelease(release)));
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
  const read = () =>
    runInDurableObject(
      env.AGGREGATE_VERSION_REPO.getByName(repoName),
      instance => instance.executeAggregateQuery(query),
    );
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
  const interrupted = read();
  const rejected = expect(interrupted).rejects.toThrow();
  await expect.poll(() => queries.mock.calls.length).toBe(1);
  const overlapping = read();
  await expect.poll(() => queries.mock.calls.length).toBe(2);
  const reads = (count: number) => [{ method: 'executeAggregateQuery', count }];
  const blocked = { status: 'blocked', release };
  let registrationId: string;
  try {
    const decision = await retire();
    expect(decision).toEqual({
      ...blocked,
      blockers: [
        {
          ...owner,
          registrationId: expect.any(String),
          status: 'active',
          reads: reads(2),
        },
      ],
    });
    const live = decision.status === 'blocked' && decision.blockers[0];
    if (!live || !('registrationId' in live)) {
      expect.fail('Expected the live read registration');
    }
    registrationId = live.registrationId;
  } finally {
    complete.resolve();
  }
  expect((await overlapping).result._tag).toBe('Success');
  const previous = { ...owner, registrationId };
  expect(await retire()).toEqual({
    ...blocked,
    blockers: [{ ...previous, status: 'active', reads: reads(1) }],
  });

  const inspect = AggregateVersionRepo.prototype.inspectPinnedReads;
  using inspection = vi
    .spyOn(AggregateVersionRepo.prototype, 'inspectPinnedReads')
    .mockRejectedValueOnce(new Error('AggregateVersionRepo unavailable'));
  expect(await retire()).toEqual({
    ...blocked,
    blockers: [{ ...previous, status: 'unreachable' }],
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
  const retirement = retire();
  await expect.poll(() => inspectedIdle).toBe(true);
  const retried = read();
  try {
    await expect.poll(() => queries.mock.calls.length).toBe(3);
    reply.resolve();
    const active = {
      ...blocked,
      blockers: [
        {
          ...owner,
          registrationId: expect.not.stringMatching(registrationId),
          status: 'active',
          reads: reads(1),
        },
      ],
    };
    expect(await retirement).toEqual(active);
    expect((await catalog().releaseReleaseUse(previous)).result._tag).toBe(
      'Success',
    );
    expect(await retire()).toEqual(active);
  } finally {
    reply.resolve();
    finishRetry.resolve();
  }
  expect((await retried).result._tag).toBe('Success');
  expect(await retire()).toEqual({ status: 'retired', release });
  expect((await read()).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
  expect(queries).toHaveBeenCalledTimes(3);
});
