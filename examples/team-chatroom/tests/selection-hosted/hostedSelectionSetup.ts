import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { expect } from 'vitest';

import { makeRetirementSpec } from '../../../../packages/system-worker/tests/activateReleaseRetirements.ts';

import type { makeHostedSelectionPins } from './hostedSelectionPins.ts';

type IHostedSelectionPin = ReturnType<typeof makeHostedSelectionPins>[number];

async function beginHostedCatalog(
  spec: ISystemSpec,
  pins: IHostedSelectionPin[],
  servingOrder: number,
  incompatible?: string,
) {
  const catalog = exports.SystemRepo.getByName('system');
  const attempt = {
    attemptId: crypto.randomUUID(),
    acceptanceOrder: servingOrder + 1,
  };
  expect(
    await catalog.hostedDeployment('selection-hosted-workerd', {
      action: 'begin',
      ...attempt,
      spec,
      modules: pins.map(({ release, buildSha256 }) => ({
        release,
        buildSha256,
      })),
      expectedServingOrder: servingOrder,
      expectedCatalogOrder: servingOrder,
    }),
  ).toMatchObject(
    incompatible
      ? {
          status: 'incompatible',
          reason: expect.stringContaining(incompatible),
        }
      : { status: 'ready' },
  );
  return attempt;
}

export async function acceptInitialHostedCatalog(
  spec: ISystemSpec,
  pins: IHostedSelectionPin[],
  aggregateName: string,
  aggregateIds: string[],
) {
  const catalog = exports.SystemRepo.getByName('system');
  const attempt = await beginHostedCatalog(spec, pins, 0);
  for (const aggregateId of aggregateIds) {
    expect(
      (await catalog.registerAggregate({ aggregateName, aggregateId })).result,
    ).toMatchObject({ _tag: 'Success' });
  }
  expect(
    await catalog.hostedDeployment('selection-hosted-workerd', {
      action: 'commit',
      ...attempt,
      pins,
    }),
  ).toMatchObject({ outcome: 'activated', servingOrder: 1 });
  return attempt;
}

export async function acceptHostedSuccessor(
  spec: ISystemSpec,
  pins: IHostedSelectionPin[],
  servingOrder = 1,
) {
  const catalog = exports.SystemRepo.getByName('system');
  const attempt = await beginHostedCatalog(spec, pins, servingOrder);
  expect(
    await catalog.hostedDeployment('selection-hosted-workerd', {
      action: 'commit',
      ...attempt,
      pins,
    }),
  ).toMatchObject({ outcome: 'activated', servingOrder: servingOrder + 1 });
  return attempt;
}

export async function activateHostedRetirement(
  spec: ISystemSpec,
  pins: IHostedSelectionPin[],
  releases: readonly IOwnerRelease[],
  order: number,
) {
  const retirement = makeRetirementSpec(spec, releases);
  const attempt = await acceptHostedSuccessor(retirement, pins, order);
  await runDurableObjectAlarm(exports.SystemRepo.getByName('system'));
  return { attempt, retirement };
}

export async function expectHostedRetirementRefusal(
  spec: ISystemSpec,
  pins: IHostedSelectionPin[],
  releases: readonly IOwnerRelease[],
  order: number,
  reason: string,
) {
  await beginHostedCatalog(
    makeRetirementSpec(spec, releases),
    pins,
    order,
    reason,
  );
}

export async function expectHostedRetirementComplete(
  releases: readonly IOwnerRelease[],
) {
  const catalog = exports.SystemRepo.getByName('system');
  await expect
    .poll(
      async () => {
        const { result } = await catalog.retireReleases(releases);
        if (result._tag === 'Success' && result.success.status === 'retiring') {
          await runDurableObjectAlarm(catalog);
        }
        return result;
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      _tag: 'Success',
      success: { status: 'retired', releases },
    });
}
