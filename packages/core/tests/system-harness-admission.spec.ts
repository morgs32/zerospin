import { expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import type { ISystemHarnessApi } from '@zerospin/core/testing/systemHarness/types';
import { CuidFactory } from '@zerospin/shapes';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

it.effect('assigns fresh IDs to concurrent direct Service invocations', () =>
  Effect.gen(function* () {
    const readCommandId = makeServiceContractRelease(
      defineServiceContract('readCommandId'),
      {
        version: 1,
        payload: {},
        result: Schema.String,
        program: ({ command }) =>
          command.kind === 'system'
            ? Effect.succeed(command.id)
            : Effect.die('Expected a direct System command'),
      },
    );
    const release = makeServiceRelease(defineService({ name: 'orders' }), {
      version: 1,
      models: {},
      system: { readCommandId },
    });
    const boundApi = yield* Deferred.make<ISystemHarnessApi>();
    yield* makeSystemHarness({
      system: makeSystem({
        name: 'shop',
        aggregates: {},
        services: { orders: { releases: { 1: release } } },
      }),
      layer: api => Layer.effectDiscard(Deferred.succeed(boundApi, api)),
    });
    const api = yield* Deferred.await(boundApi);
    const invocation = api.executeServiceCommand(release, {
      contractName: 'readCommandId',
      payload: {},
    });
    const outcomes = yield* Effect.all([invocation, invocation], {
      concurrency: 2,
    });
    const ids = outcomes.map(({ result }) => {
      if (result._tag === 'Failure') expect.fail(result.failure.message);
      expect(result.success).toMatch(/^cmd_orders_[0-9a-f]{8}-[0-9a-f]{4}-7/u);
      return result.success;
    });
    expect(new Set(ids).size).toBe(2);
  }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('test'))),
);
