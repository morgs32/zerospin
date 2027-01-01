import type { ISystemSpec } from '@zerospin/core/system/types';
import type { getHostedReleases } from '@zerospin/system-worker/hostedBundleManifest';
import { exports } from 'cloudflare:workers';
import { expect } from 'vitest';

export type IHostedSelectionPin = {
  release: ReturnType<typeof getHostedReleases>[number];
  buildSha256: string;
  installationId: string;
  versionId: string;
  namespaceIds: { Repo: string };
};

async function beginHostedCatalog(
  spec: ISystemSpec,
  pins: IHostedSelectionPin[],
  servingOrder: number,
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
  ).toMatchObject({ status: 'ready' });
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
) {
  const catalog = exports.SystemRepo.getByName('system');
  const attempt = await beginHostedCatalog(spec, pins, 1);
  expect(
    await catalog.hostedDeployment('selection-hosted-workerd', {
      action: 'commit',
      ...attempt,
      pins,
    }),
  ).toMatchObject({ outcome: 'activated', servingOrder: 2 });
}
