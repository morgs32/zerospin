import { isContractFinalized } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeAggregateReleaseWorker } from '@zerospin/owner-release-worker/AggregateReleaseWorker';
import { makeServiceReleaseWorker } from '@zerospin/owner-release-worker/ServiceReleaseWorker';
import { expect, it, vi } from 'vitest';

import { aggregateFinishV1 } from './isolated-lineage/aggregateFinishV1.ts';
import { aggregateShopV2 } from './isolated-lineage/aggregateShopV2.ts';
import { makeServiceCheckoutV1 } from './isolated-lineage/serviceCheckoutV1.ts';
import { makeServiceFinishV1 } from './isolated-lineage/serviceFinishV1.ts';
import { makeServiceShopV1 } from './isolated-lineage/serviceShopV1.ts';
import { makeServiceShopV2 } from './isolated-lineage/serviceShopV2.ts';

vi.mock('partyserver', () => ({ Server: class {} }));
vi.mock('cloudflare:workers', () => ({
  env: {},
  DurableObject: class {},
  WorkerEntrypoint: class {},
  RpcTarget: class {},
}));

const config = { systemName: 'store', systemSpecHash: undefined };

it('finalizes a retained continuation in an isolated Aggregate release', () => {
  expect(isContractFinalized(aggregateFinishV1)).toBe(false);
  makeAggregateReleaseWorker(aggregateShopV2, config);
  expect(isContractFinalized(aggregateFinishV1)).toBe(true);
});

it('finalizes retained continuations in an isolated Service release and its independent build', () => {
  const primary = makeCheckoutServiceBuild();
  const alternate = makeCheckoutServiceBuild();

  expect(isContractFinalized(primary.finish)).toBe(false);
  expect(isContractFinalized(alternate.finish)).toBe(false);
  makeServiceReleaseWorker(primary.release, config, {
    alternate: alternate.release,
  });
  expect(isContractFinalized(primary.finish)).toBe(true);
  expect(isContractFinalized(alternate.finish)).toBe(true);
});

// Each build imports independent declarations with the same portable identity.
function makeCheckoutServiceBuild() {
  const finish = makeServiceFinishV1();
  const checkout = makeServiceCheckoutV1(finish);
  return { release: makeServiceShopV2(makeServiceShopV1(checkout)), finish };
}
