import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import { listPinnedOwnerReleases } from '../../src/workerConfiguration/workerConfiguration.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { system } from './system.ts';

it('rejects the first Aggregate read and admission when retirement commits before their registrations', async () => {
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  const systemId = getInstanceSystemId();
  const catalog = exports.SystemRepo.getByName('system');
  expect(
    (
      await catalog.registerSystemSpec({
        spec: makeSystemSpec({ system }),
        ownerReleases: listPinnedOwnerReleases(),
      })
    ).result._tag,
  ).toBe('Success');

  const aggregateId = 'acc_first_command';
  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${systemId}/${aggregateId}/account`,
  );
  const readId = 'acc_first_read';
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: { ...release, systemId, aggregateId: readId },
    }),
  );
  expect((await chain.awaitStartup()).result._tag).toBe('Success');
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  const command = {
    ...release,
    origin: 'direct',
    aggregateId,
    commandName: 'observeTime',
    contractVersion: 1,
    payload: '{}',
  } as const;
  const db = makeQueryDbVersion({
    models: system.aggregates.account.releases[1].models,
  });
  const query = prepareReadQuery(db.findMany(reservationV1)).request;

  const grant = Promise.withResolvers<void>();
  const register = SystemRepo.prototype.registerReleaseUse;
  using registrations = vi
    .spyOn(SystemRepo.prototype, 'registerReleaseUse')
    .mockImplementation(async function (this: SystemRepo, registration) {
      await grant.promise;
      return register.call(this, registration);
    });
  const admission = chain.admitDirectCommand({ command });
  const read = repo.executeAggregateQuery(query);
  const retired = {
    _tag: 'Success',
    success: { releases: [release], status: 'retired' },
  };
  try {
    await expect
      .poll(
        () => registrations.mock.calls.map(([owner]) => owner.repoName).sort(),
        { timeout: 5_000 },
      )
      .toEqual([
        `ac_${systemId}/${aggregateId}/account`,
        `avr_${systemId}/${readId}/account/1`,
      ]);
    expect((await activateReleaseRetirements([release]))._tag).toBe('Success');
    await expect
      .poll(async () => (await catalog.retireReleases([release])).result, {
        timeout: 5_000,
      })
      .toEqual(retired);
  } finally {
    grant.resolve();
  }

  const rejection = {
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  };
  expect((await admission).result).toMatchObject(rejection);
  expect(await read).toMatchObject({ result: rejection });
  expect(
    (
      await chain.admitDirectCommand({
        command: {
          ...command,
          aggregateVersion: 2,
          contractVersion: 2,
        },
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { aggregateIndex: 1 } });

  await evictDurableObject(catalog);
  expect(
    (await exports.SystemRepo.getByName('system').retireReleases([release]))
      .result,
  ).toEqual(retired);
}, 20_000);
