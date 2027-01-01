import { describe, expect, it } from '@effect/vitest';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeContractSpec } from '@zerospin/core/declaration/makeContractSpec';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { receiptsServiceReleaseV1 } from './fixtures/receipts/receiptsServiceReleaseV1.ts';

const exactSource =
  'Operation continuation must match its exact source and release inventory';
const externalPayload =
  'External operation payload must match its exact registered request';
const decodeRelease = Schema.decodeUnknownSync(ReleaseSpecSchema);
const decodeSystem = Schema.decodeUnknownSync(SystemSpecSchema);

describe('External continuation declarations', () => {
  const release = makeReleaseSpec(receiptsServiceReleaseV1);
  const system = makeSystemSpec({
    system: makeSystem({
      name: 'mail',
      aggregates: {},
      services: { receipts: { releases: { 1: receiptsServiceReleaseV1 } } },
    }),
  });

  it.each(['sendExternalReceipt', 'recordReceiptDelivery'])(
    'refuses a trusted grant for %s in the execution inventory',
    name => {
      const local = structuredClone(release);
      if (!('service' in local)) expect.fail('Expected a Service ReleaseSpec');
      const registered = structuredClone(system);
      const registeredRelease = registered.services.receipts!.releases[1]!;
      expect(local.service.contracts[name]).toBe(1);
      expect(local.service.trustedContracts).not.toHaveProperty(name);
      for (const spec of [local.service, registeredRelease]) {
        Reflect.set(spec.trustedContracts, name, 1);
      }
      const error =
        'Trusted contract grant requires an ordinary invocation contract';
      expect(() => decodeRelease(local)).toThrow(error);
      expect(() => decodeSystem(registered)).toThrow(error);
    },
  );

  it.each([
    {
      field: 'payload',
      error: exactSource,
      forge: (contracts: typeof release.contracts) =>
        Reflect.set(
          contracts.recordReceiptDelivery![1]!.continues!,
          'payloadJsonSchema',
          {},
        ),
    },
    {
      field: 'response',
      error: exactSource,
      forge: (contracts: typeof release.contracts) =>
        Reflect.set(
          contracts.sendExternalReceipt![1]!.external!,
          'responseJsonSchema',
          Schema.toJsonSchemaDocument(Schema.String),
        ),
    },
    {
      field: 'operation payload',
      error: externalPayload,
      forge: (contracts: typeof release.contracts) => {
        const operation = contracts.requestReceipt![1]!.operations.find(
          operation => operation.operationName === 'external',
        );
        Reflect.set(operation!, 'payloadJsonSchema', {});
      },
    },
  ])(
    'checks the $field against the registered external request',
    ({ forge, error }) => {
      const local = structuredClone(release);
      const registered = structuredClone(system);
      forge(local.contracts);
      forge(registered.services.receipts!.contractVersions);
      expect(() => decodeRelease(local)).toThrow(error);
      expect(() => decodeSystem(registered)).toThrow(error);
    },
  );
});

describe('Command continuation declarations', () => {
  const orders = defineService({ name: 'orders' });
  const storefront = defineAggregate({ name: 'shop' });
  const booking = makeModel({
    definition: defineModel({ name: 'booking', abbreviation: 'bkg' }),
    version: 1,
    attributes: {
      item: primitives.text(),
      status: primitives.enum({ values: ['held', 'payment-requested'] }),
    },
    indexes: [],
  });
  const reserve = makeContract({
    definition: defineServiceContract('reserve'),
    version: 1,
    payload: { item: primitives.text() },
    result: Schema.NumberFromString.annotate({ identifier: 'Reservation' }),
    operations: { create: booking.operations.create },
    program: ({ payload, operations }) =>
      operations
        .create({
          resourceId: 'bkg_reserved',
          attributes: { item: payload.item, status: 'held' },
        })
        .pipe(Effect.as(1)),
  });
  const finish = makeContinuation({
    definition: defineAggregateContract('finish'),
    version: 1,
    continues: reserve,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
  const checkout = makeContract({
    definition: defineAggregateContract('checkout'),
    version: 1,
    payload: reserve.payload,
    operations: {
      send: makeCommandOperation({
        destination: { service: orders, version: 1 },
        contract: reserve,
        continuation: finish,
      }),
    },
    program: ({ payload, operations }) => operations.send({ payload }),
  });
  const charge = defineAggregateExternalContract({
    name: 'charge',
    version: 1,
    payload: {
      item: primitives.text(),
      date: primitives.date({ nullable: true }),
      details: primitives.json({
        schema: Schema.Struct({ id: Schema.String }).annotate({
          identifier: 'ReservationDetails',
        }),
      }),
    },
    response: Schema.Struct({ id: Schema.String }).annotate({
      identifier: 'Charge',
    }),
  });
  const paid = makeContinuation({
    definition: defineAggregateContract('paid'),
    version: 1,
    continues: charge,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
  const confirm = makeContract({
    definition: defineAggregateContract('confirm'),
    version: 1,
    payload: charge.payload,
    operations: { create: booking.operations.create },
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: 'bkg_confirmed',
        attributes: { item: payload.item, status: 'payment-requested' },
      }),
  });
  const shop = makeAggregate({
    definition: storefront,
    version: 1,
    models: { booking },
    actors: {},
    external: {
      charge: makeExternalContract({
        definition: charge,
        request: () => Effect.succeed({ id: 'payment' }),
        continuation: paid,
      }),
    },
    extensions: {
      confirm: makeAggregateContractExtension(confirm, {
        models: {},
        operations: { charge: charge.externalOperation },
        program: ({ operations, payload }) => operations.charge({ payload }),
      }),
    },
    contracts: { checkout, confirm },
  });
  const confirmed = makeContinuation({
    definition: defineServiceContract('confirmed'),
    version: 1,
    continues: confirm,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
  const destination = makeService({
    definition: orders,
    version: 1,
    models: { booking },
    contracts: { reserve },
    actors: {},
    extensions: {
      reserve: makeServiceContractExtension(reserve, {
        models: {},
        operations: {
          confirm: makeCommandOperation({
            destination: { aggregate: storefront, version: 1 },
            contract: confirm,
            continuation: confirmed,
          }),
        },
        program: ({ payload, operations }) =>
          operations.confirm({
            aggregateId: 'store',
            payload: {
              item: payload.item,
              date: null,
              details: { id: payload.item },
            },
          }),
      }),
    },
  });
  const nextShop = upgradeAggregate({
    branchFrom: shop,
    version: 2,
    contracts: { checkout: null },
    external: { charge: null },
    extensions: { confirm: null },
  });
  const reserveV2 = upgradeContract({
    from: reserve,
    version: 2,
    payload: { quantity: primitives.integer() },
    up: ({ payload }) => ({ ...payload, quantity: 1 }),
    down: (): typeof AdapterRefused => AdapterRefused,
    result: Schema.Number,
  });
  const nextOrders = upgradeService({
    branchFrom: destination,
    version: 2,
    contracts: { reserve: reserveV2 },
    extensions: { reserve: null },
  });
  const system = makeSystemSpec({
    system: makeSystem({
      name: 'store',
      aggregates: { shop: { releases: { 1: shop, 2: nextShop } } },
      services: { orders: { releases: { 1: destination, 2: nextOrders } } },
    }),
  });

  it('preserves the original declarations and retained continuations after withdrawal', () => {
    expect(decodeSystem(JSON.parse(JSON.stringify(system)))).toEqual(system);
    const cases = [
      { original: shop, successor: nextShop, names: ['finish', 'paid'] },
      { original: destination, successor: nextOrders, names: ['confirmed'] },
    ];
    for (const { original, successor, names } of cases) {
      const originalSpec = makeReleaseSpec(original);
      const successorSpec = makeReleaseSpec(successor);
      expect(decodeRelease(JSON.parse(JSON.stringify(originalSpec)))).toEqual(
        originalSpec,
      );
      expect(decodeRelease(JSON.parse(JSON.stringify(successorSpec)))).toEqual(
        successorSpec,
      );
      for (const name of names) {
        expect(original.contracts).not.toHaveProperty(name);
        expect(successor.contracts).not.toHaveProperty(name);
        expect(originalSpec.contracts[name]?.[1]?.continues).toBeDefined();
        expect(successorSpec.contracts[name]).toEqual(
          originalSpec.contracts[name],
        );
      }
    }
    const shopFacts = system.aggregates.shop!;
    expect(
      shopFacts.contractVersions.checkout?.[1]?.commandOperations.send
        ?.continuation,
    ).toEqual({ commandName: 'finish', version: 1 });
    expect(
      shopFacts.contractVersions.charge?.[1]?.external?.continuation,
    ).toEqual({ commandName: 'paid', version: 1 });
    expect(shopFacts.releases[2]?.contracts).toMatchObject({
      finish: 1,
      paid: 1,
    });
    expect(shopFacts.releases[2]?.contracts).toMatchObject({ checkout: 1 });
    expect(shopFacts.releases[2]?.trustedContracts).not.toHaveProperty(
      'checkout',
    );
    expect(shopFacts.releases[2]?.external).toEqual({});
    expect(
      getReleaseDependencies(system, {
        aggregateName: 'shop',
        aggregateVersion: 1,
      }),
    ).toContainEqual({
      caller: 'checkout',
      binding: 'command',
      release: { serviceName: 'orders', serviceVersion: 1 },
      contractName: 'reserve',
      contractVersion: 1,
    });
    expect(
      getReleaseDependencies(system, {
        aggregateName: 'shop',
        aggregateVersion: 2,
      }),
    ).toEqual([]);
    const orderFacts = system.services.orders!;
    expect(
      orderFacts.releases[1]?.extensions?.reserve?.commandOperations.confirm
        ?.continuation,
    ).toEqual({ commandName: 'confirmed', version: 1 });
    expect(orderFacts.releases[2]?.contracts).toMatchObject({ confirmed: 1 });
    expect(orderFacts.releases[2]?.extensions).toBeUndefined();
  });

  it('rejects replacing retained trusted replay with a same-name external implementation', () => {
    const definition = defineAggregateExternalContract({
      name: 'checkout',
      version: 2,
      payload: {},
      response: Schema.String,
    });
    expect(() =>
      upgradeAggregate({
        branchFrom: nextShop,
        version: 3,
        external: {
          checkout: makeExternalContract({
            definition,
            request: () => Effect.succeed('external checkout'),
          }),
        },
      }),
    ).toThrow(
      'Cannot replace replay contract checkout with a different execution kind',
    );
  });

  it('can end private continuation support after withdrawing its trusted parent', () => {
    const ended = upgradeAggregate({
      branchFrom: nextShop,
      version: 3,
      endSupport: ['finish'],
    });
    const portable = makeReleaseSpec(ended);
    expect(decodeRelease(portable)).toEqual(portable);
    expect(portable).toMatchObject({
      aggregate: {
        contracts: { checkout: 1, paid: 1 },
        endSupport: ['finish'],
      },
    });
    expect(portable.contracts).not.toHaveProperty('finish');
  });

  it.each([
    { release: nextShop, name: 'finish' },
    { release: nextOrders, name: 'confirmed' },
  ])(
    'rejects an extension on retained $name in portable declarations',
    ({ release, name }) => {
      const local = makeReleaseSpec(release);
      const registered = structuredClone(system);
      const localRelease =
        'aggregate' in local ? local.aggregate : local.service;
      const registeredRelease =
        'aggregate' in local
          ? registered.aggregates.shop!.releases[2]!
          : registered.services.orders!.releases[2]!;
      const extension = {
        sourceVersion: 1,
        models: {},
        operations: [],
        commandOperations: {},
      };
      for (const spec of [localRelease, registeredRelease]) {
        Reflect.set(spec, 'extensions', { [name]: extension });
      }
      expect(() => decodeRelease(local)).toThrow(
        'A continuation cannot have a contract extension',
      );
      expect(() => decodeSystem(registered)).toThrow(
        'A continuation cannot have a contract extension',
      );
    },
  );

  it('accepts the same registered fields in a different JSON object order', () => {
    const local = makeReleaseSpec(shop);
    const registered = structuredClone(system);
    for (const contracts of [
      local.contracts,
      registered.aggregates.shop!.contractVersions,
    ]) {
      for (const name of ['charge', 'confirm']) {
        const contract = contracts[name]![1]!;
        const reversed = Object.fromEntries(
          Object.entries(contract.payloadShape).reverse(),
        );
        Reflect.set(contract, 'payloadShape', reversed);
      }
    }
    expect(decodeRelease(local)).toEqual(local);
    expect(decodeSystem(registered)).toEqual(registered);
  });

  it.each([
    { continuation: 'paid', field: 'payloadJsonSchema' },
    { continuation: 'finish', field: 'inputJsonSchema' },
  ])('rejects a forged $field on $continuation', ({ continuation, field }) => {
    const local = makeReleaseSpec(shop);
    Reflect.set(local.contracts[continuation]![1]!.continues!, field, {});
    expect(() => decodeRelease(local)).toThrow(exactSource);
  });

  it.each([
    {
      field: 'payloadJsonSchema',
      value: {},
      error: externalPayload,
    },
    {
      field: 'family',
      value: 'service',
      error: 'External operation must match the owner external grant',
    },
  ])(
    'checks the $field of an extension’s external operation',
    ({ field, value, error }) => {
      const local = makeReleaseSpec(shop);
      if (!('aggregate' in local)) throw new Error('Expected an Aggregate');
      const registered = structuredClone(system);
      for (const release of [
        local.aggregate,
        registered.aggregates.shop!.releases[1]!,
      ]) {
        Reflect.set(release.extensions!.confirm!.operations[0]!, field, value);
      }
      expect(() => decodeRelease(local)).toThrow(error);
      expect(() => decodeSystem(registered)).toThrow(error);
    },
  );

  it('rejects matching forgeries on the send and continuation', () => {
    const { payloadJsonSchema, inputJsonSchema } = makeContractSpec(
      makeContinuation({
        definition: defineAggregateContract('finish'),
        version: 2,
        continues: reserveV2,
        models: {},
        operations: {},
        program: () => Effect.void,
      }),
    ).continues!;
    const forged = structuredClone(system);
    const contracts = forged.aggregates.shop!.contractVersions;
    const send = contracts.checkout![1]!.commandOperations.send!;
    Reflect.set(send, 'payloadJsonSchema', payloadJsonSchema);
    Object.assign(contracts.finish![1]!.continues!, {
      payloadJsonSchema,
      inputJsonSchema,
    });
    expect(() => decodeSystem(forged)).toThrow(
      'Command operation payload must match its exact destination contract',
    );
  });

  it('checks the encoded result of the exact destination contract', () => {
    const forged = structuredClone(system);
    const contract = forged.services.orders!.contractVersions.reserve![1]!;
    const upgraded = forged.services.orders!.contractVersions.reserve![2]!;
    Reflect.set(contract, 'resultJsonSchema', upgraded.resultJsonSchema);
    expect(() => decodeSystem(forged)).toThrow(
      'Command continuation input must match the exact destination result',
    );
  });

  it('checks an extension send against the exact Aggregate declaration', () => {
    const forged = structuredClone(system);
    const confirm = forged.aggregates.shop!.contractVersions.confirm![1]!;
    Reflect.set(confirm, 'payloadShape', {});
    expect(() => decodeSystem(forged)).toThrow(
      'Command operation payload must match its exact destination contract',
    );
  });
});
