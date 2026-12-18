import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { env } from 'cloudflare:workers';
import { expect, vi } from 'vitest';

import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { testIn } from '../workerdProject.ts';

import { system } from './system.ts';

const it = testIn('repo-lifecycle');

it('refuses a hash-matching candidate with a missing release contract before catalog acceptance', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const spec = makeSystemSpec({ system });
  const account = spec.aggregates.account!;
  const release = account.releases[1]!;
  const candidate = {
    ...spec,
    aggregates: {
      ...spec.aggregates,
      account: {
        ...account,
        releases: {
          ...account.releases,
          1: { ...release, contracts: { ...release.contracts, missing: 1 } },
        },
      },
    },
  };
  candidate.hash = hashSystemSpec(candidate);
  expect((await catalog.preflightDeployment(candidate)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-invalid' },
  });
  expect(await catalog.hasAcceptedSystemSpec(candidate.hash)).toBe(false);
});

it('validates catalog lookup selectors and preserves the accepted declaration after retirement', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const spec = makeSystemSpec({ system });
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  const instance = { ...release, aggregateId: 'acc_instance' };
  // @ts-expect-error The native executable lookup requires an exact release.
  const missing = await catalog.getExecutableOwnerSpec();
  const invalidRelease = {
    _tag: 'Failure',
    failure: { code: 'owner-release-invalid' },
  };
  expect(missing.result).toMatchObject(invalidRelease);
  expect((await catalog.getExecutableOwnerSpec(instance)).result).toMatchObject(
    invalidRelease,
  );
  expect((await catalog.getAcceptedSystemSpec(instance)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-invalid' },
  });
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  expect((await catalog.getAcceptedSystemSpec(release)).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
});

it('inspects successive first registrations during retirement and reports the unreachable AggregateChain until retry', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  function registration(aggregateId: string) {
    const repoName = `ac_${getInstanceSystemId()}/${aggregateId}/account`;
    return {
      release,
      repoName,
      repoType: 'AggregateChain',
      durableObjectId: env.AGGREGATE_CHAIN.idFromName(repoName).toString(),
      registrationId: crypto.randomUUID(),
    } as const;
  }
  const first = registration('acc_first');
  const second = registration('acc_second');
  const third = registration('acc_third');
  expect((await catalog.registerReleaseUse(first)).result._tag).toBe('Success');

  const firstReply = Promise.withResolvers<void>();
  const secondReply = Promise.withResolvers<void>();
  const inspected: string[] = [];
  let loseThirdReply = true;
  const inspect = AggregateChain.prototype.inspectReleaseWork;
  using _inspection = vi
    .spyOn(AggregateChain.prototype, 'inspectReleaseWork')
    .mockImplementation(
      async function (this: AggregateChain, version, registrationId) {
        const reply = await inspect.call(this, version, registrationId);
        inspected.push(registrationId);
        if (registrationId === first.registrationId) await firstReply.promise;
        if (registrationId === second.registrationId) await secondReply.promise;
        if (registrationId === third.registrationId && loseThirdReply) {
          loseThirdReply = false;
          throw new Error(
            'AggregateChain disconnected before its inspection reply',
          );
        }
        return reply;
      },
    );

  const retirement = catalog.retireRelease(release);
  try {
    await expect.poll(() => inspected).toEqual([first.registrationId]);
    expect((await catalog.registerReleaseUse(second)).result._tag).toBe(
      'Success',
    );
    firstReply.resolve();
    await expect
      .poll(() => inspected)
      .toEqual([first.registrationId, second.registrationId]);
    expect((await catalog.registerReleaseUse(third)).result._tag).toBe(
      'Success',
    );
    secondReply.resolve();
    expect((await retirement).result).toEqual({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release,
        blockers: [{ ...third, status: 'unreachable' }],
      },
    });
  } finally {
    firstReply.resolve();
    secondReply.resolve();
  }
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  expect(inspected).toEqual([
    first.registrationId,
    second.registrationId,
    third.registrationId,
    third.registrationId,
  ]);
});
