import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { isContractFinalized } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { makeAggregateReleaseWorker } from '@zerospin/owner-release-worker/AggregateReleaseWorker';
import { makeServiceReleaseWorker } from '@zerospin/owner-release-worker/ServiceReleaseWorker';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

vi.mock('partyserver', () => ({ Server: class {} }));
vi.mock('cloudflare:workers', () => ({
  env: {},
  DurableObject: class {},
  WorkerEntrypoint: class {},
  RpcTarget: class {},
}));

const config = { systemName: 'store', systemSpecHash: undefined };
const destination = { service: defineService({ name: 'orders' }), version: 1 };
const order = makeContract({
  definition: defineServiceContract('order'),
  version: 1,
  payload: {},
});

it('finalizes a retained continuation in an isolated Aggregate release', () => {
  const finish = makeContinuation({
    definition: defineAggregateContract('finish'),
    version: 1,
    continues: order,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
  const checkout = makeContract({
    definition: defineAggregateContract('checkout'),
    version: 1,
    payload: {},
    operations: {
      submit: makeCommandOperation({
        destination,
        contract: order,
        continuation: finish,
      }),
    },
  });
  const shopV1 = makeAggregate({
    definition: defineAggregate({ name: 'shop' }),
    version: 1,
    models: {},
    actors: {},
    contracts: { checkout },
  });
  const shopV2 = upgradeAggregate({
    branchFrom: shopV1,
    version: 2,
    contracts: { checkout: null },
  });

  expect(isContractFinalized(finish)).toBe(false);
  makeAggregateReleaseWorker(shopV2, config);
  expect(isContractFinalized(finish)).toBe(true);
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
  const finish = makeContinuation({
    definition: defineServiceContract('finish'),
    version: 1,
    continues: order,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
  const checkout = makeContract({
    definition: defineServiceContract('checkout'),
    version: 1,
    payload: {},
    operations: {
      submit: makeCommandOperation({
        destination,
        contract: order,
        continuation: finish,
      }),
    },
  });
  const shopV1 = makeService({
    definition: defineService({ name: 'shop' }),
    version: 1,
    models: {},
    contracts: { checkout },
  });
  const release = upgradeService({
    rebuildFrom: shopV1,
    version: 2,
    contracts: { checkout: null },
  });
  return { release, finish };
}
