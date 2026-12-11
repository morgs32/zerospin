import { expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import type { ISystemHarnessApplicationApi } from '@zerospin/core/testing/systemHarness/types';
import { CuidFactory } from '@zerospin/shapes';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

it.effect('exposes distinct command IDs to concurrent Service extensions', () =>
  Effect.gen(function* () {
    const commandIds: string[] = [];
    const commandKinds: string[] = [];
    const readCommandId = makeServiceContractRelease(
      defineServiceContract('readCommandId'),
      {
        version: 1,
        payload: {},
        result: Schema.String,
        program: () => Effect.succeed('executed'),
      },
    );
    const extension = makeServiceContractExtension(readCommandId, {
      models: {},
      operations: {},
      program: ({ commandId, kind }) =>
        Effect.sync(() => {
          commandIds.push(commandId);
          commandKinds.push(kind);
        }),
    });
    const release = makeServiceRelease(defineService({ name: 'orders' }), {
      version: 1,
      models: {},
      system: { readCommandId },
      extensions: { readCommandId: extension },
    });
    const boundApi = yield* Deferred.make<ISystemHarnessApplicationApi>();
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
      expect(result.success).toBe('executed');
      return result.success;
    });
    expect(ids).toHaveLength(2);
    expect(commandIds).toHaveLength(2);
    expect(new Set(commandIds).size).toBe(2);
    expect(
      commandIds.every(id => /^cmd_orders_[0-9a-f]{8}-[0-9a-f]{4}-7/u.test(id)),
    ).toBe(true);
    expect(new Set(commandKinds)).toEqual(new Set(['system']));
  }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('test'))),
);
