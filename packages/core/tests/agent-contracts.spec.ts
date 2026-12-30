import { it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import type { AgentCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { evaluatePreparedContract } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { encodeContractResult } from '@zerospin/core/contracts/resultCodec';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { Context, Effect, Exit, Schema } from 'effect';
import { describe, expect } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

const resource = defineModel({ name: 'reservation', abbreviation: 'rsv' });

const admitted = {
  id: 'cmd_release',
  kind: 'agent',
  agentName: 'reservations',
  agentVersion: 1,
  pushIndex: 1,
  commandName: 'release',
  contractVersion: 1,
  payload: { resourceId: 'rsv_1', dueAt: 123 },
} satisfies typeof AgentCommandSchema.Type;

const serviceCommand = {
  ...admitted,
  serviceName: 'promotion',
  serviceVersion: 1,
};
const aggregateCommand = {
  ...admitted,
  aggregateName: 'bookings',
  aggregateId: 'agg_1',
  aggregateVersion: 1,
};
const releaseService = defineServiceContract('release');
const releaseAggregate = defineAggregateContract('release');
const initial = { version: 1, resource };

describe('Agent-only contracts', () => {
  it.effect(
    'records independent Service operations and encodes void as null',
    () =>
      Effect.gen(function* () {
        const release = makeContract({
          definition: releaseService,
          ...initial,
          models: { receipt: { model: receiptV1, fields: ['recipient'] } },
          operations: { create: receiptV1.operations.create },
          program: ({ db, operations }) =>
            Effect.gen(function* () {
              if (yield* db.findFirst(receiptV1)) return;
              yield* operations.create({
                resourceId: 'rcp_1',
                attributes: {
                  recipient: 'guest@example.com',
                  deliveryState: 'pending',
                  providerReference: null,
                  failureMessage: null,
                  continuationCommandId: null,
                },
              });
            }),
        });
        const { readDb: db } = yield* openTestDb({ receipt: receiptV1 });
        const { result, operations } = yield* release.evaluate({
          command: serviceCommand,
          db,
        });
        expect(operations).toMatchObject([
          { operationName: 'create', resourceId: 'rcp_1' },
        ]);
        expect(yield* encodeContractResult(release, result)).toBeNull();
      }),
  );

  it.effect.each([
    {
      reason: 'another resource ID',
      payload: { resourceId: 'rcp_1', dueAt: 123 },
    },
    {
      reason: 'a fractional timestamp',
      payload: { ...admitted.payload, dueAt: 1.5 },
    },
    { reason: 'extra fields', payload: { ...admitted.payload, extra: 1 } },
  ])('rejects $reason', ({ payload }) =>
    Effect.gen(function* () {
      const release = makeContract({ definition: releaseService, ...initial });
      const { readDb: db } = yield* openTestDb({});
      const exit = yield* Effect.exit(
        release.evaluate({
          command: { ...serviceCommand, payload },
          db,
        }),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { code: 'validate-command-payload-failed' },
      });
    }),
  );

  it.effect.each([
    {
      reason: 'System command',
      command: {
        ...serviceCommand,
        kind: 'system',
        origin: 'system',
      },
    },
    {
      reason: 'claims-bearing Agent command',
      command: { ...serviceCommand, claims: {} },
    },
  ] as const)('refuses a $reason before calling the program', ({ command }) =>
    Effect.gen(function* () {
      let calls = 0;
      const release = makeContract({
        definition: releaseService,
        ...initial,
        program: () =>
          Effect.sync(() => {
            calls++;
          }),
      });
      const { readDb: db } = yield* openTestDb({});
      const exit = yield* Effect.exit(
        release.evaluate({
          command,
          db,
        }),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { code: 'agent-contract-invocation-invalid' },
      });
      expect(calls).toBe(0);
    }),
  );

  it.effect('rejects claims before running a prepared Agent invocation', () =>
    Effect.gen(function* () {
      let calls = 0;
      const contract = makeContract({
        definition: releaseService,
        ...initial,
        program: () =>
          Effect.sync(() => {
            calls++;
          }),
      });
      const { readDb: db } = yield* openTestDb({});
      const invocation = yield* prepareServiceInvocation({
        contract,
        command: { ...serviceCommand, claims: { userId: 'member' } },
      });
      const exit = yield* evaluatePreparedContract(invocation, db).pipe(
        Effect.provideContext(Context.makeUnsafe<unknown>(new Map())),
        Effect.exit,
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { code: 'agent-contract-invocation-invalid' },
      });
      expect(calls).toBe(0);
    }),
  );

  it('recognizes only claims-free Agent commands as known inputs', () => {
    const release = makeContract({ definition: releaseService, ...initial });
    const known = Schema.is(release.knownCommandSchema);
    expect(known(serviceCommand)).toBe(true);
    expect(
      known({
        ...serviceCommand,
        kind: 'system',
        origin: 'system',
      }),
    ).toBe(false);
    expect(known({ ...serviceCommand, claims: {} })).toBe(false);
  });

  const expire = makeContract({
    definition: releaseAggregate,
    ...initial,
    result: Schema.Struct({ released: Schema.Boolean }),
    failures: { stale: ContractError.schema({ code: 'reservation-stale' }) },
    program: ({ payload, failures }) =>
      payload.dueAt === 123
        ? Effect.succeed({ released: false })
        : Effect.fail(failures.stale.make()),
  });
  it.effect('encodes the Aggregate program’s declared success', () =>
    Effect.gen(function* () {
      const { readDb: db } = yield* openTestDb({});
      const { result } = yield* expire.evaluate({
        command: aggregateCommand,
        db,
      });
      expect(yield* encodeContractResult(expire, result)).toEqual({
        released: false,
      });
    }),
  );
  it.effect('returns the Aggregate program’s declared failure', () =>
    Effect.gen(function* () {
      const { readDb: db } = yield* openTestDb({});
      const exit = yield* Effect.exit(
        expire.evaluate({
          command: {
            ...aggregateCommand,
            payload: { ...admitted.payload, dueAt: 124 },
          },
          db,
        }),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { scope: 'contract', code: 'reservation-stale' },
      });
    }),
  );

  const ordinaryService = makeContract({
    definition: releaseService,
    version: 1,
    payload: {},
  });
  const ordinaryAggregate = makeContract({
    definition: releaseAggregate,
    version: 1,
    payload: {},
  });
  const agentService = makeContract({ definition: releaseService, ...initial });
  const agentAggregate = makeContract({
    definition: releaseAggregate,
    ...initial,
  });
  it.each([
    {
      family: 'Aggregate',
      extend: makeAggregateContractExtension,
      source: agentAggregate,
    },
    {
      family: 'Service',
      extend: makeServiceContractExtension,
      source: agentService,
    },
  ])(
    'rejects an Agent-only $family extension source',
    ({ family, extend, source }) => {
      expect(() =>
        Reflect.apply(extend, undefined, [
          source,
          { models: {}, operations: {}, program: () => Effect.void },
        ]),
      ).toThrow(
        `A contract extension requires an exact ordinary ${family} contract`,
      );
    },
  );

  it.each([
    {
      name: 'ordinary Service to Agent',
      changes: { resource },
      key: 'resource',
      previous: ordinaryService,
    },
    {
      name: 'ordinary Aggregate to Agent',
      changes: { resource },
      key: 'resource',
      previous: ordinaryAggregate,
    },
    {
      name: 'Agent to ordinary Service',
      changes: { payload: {} },
      key: 'payload',
      previous: agentService,
    },
    {
      name: 'Agent to ordinary Aggregate',
      changes: { payload: {} },
      key: 'payload',
      previous: agentAggregate,
    },
  ])(
    'rejects $name without attaching a successor',
    ({ changes, key, previous }) => {
      expect(() =>
        Reflect.apply(upgradeContract, undefined, [
          { from: previous, version: 2, ...changes },
        ]),
      ).toThrow(key);
      expect(previous.next).toBeUndefined();
    },
  );

  it('rejects a decreasing version before attaching the successor', () => {
    const second = makeContract({
      definition: releaseAggregate,
      version: 2,
      resource,
    });
    expect(() => upgradeContract({ from: second, version: 1 })).toThrow(
      /higher version/,
    );
    expect(second.next).toBeUndefined();
  });

  it('refuses an authored payload even when it is supplied indirectly', () => {
    expect(() =>
      Reflect.apply(makeContract, undefined, [
        { definition: releaseAggregate, ...initial, payload: {} },
      ]),
    ).toThrow('payload');
  });

  it.each([
    { key: 'resource', value: { name: 'receipt', abbreviation: 'rcp' } },
    { key: 'payload', value: {} },
    { key: 'up', value: () => Effect.void },
    { key: 'down', value: () => Effect.void },
    { key: 'claims', value: Schema.Struct({}) },
  ])('refuses authored $key on an Agent-only upgrade', ({ key, value }) => {
    const release = makeContract({ definition: releaseService, ...initial });
    expect(() =>
      upgradeContract({ from: release, version: 2, [key]: value }),
    ).toThrow(key);
    expect(release.next).toBeUndefined();
  });
});

describe('Admitted Agent command replay', () => {
  const ResultSchema = Schema.Struct({
    resourceId: Schema.String,
    dueAt: Schema.Number,
    evaluatedBy: Schema.String,
  });
  const props = { ...initial, result: ResultSchema };
  const aggregateV1 = makeContract({
    definition: releaseAggregate,
    ...props,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'aggregateV1' }),
  });
  const aggregateV2 = upgradeContract({
    from: aggregateV1,
    version: 2,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'aggregateV2' }),
  });
  const serviceV1 = makeContract({
    definition: releaseService,
    ...props,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'serviceV1' }),
  });
  const serviceV2 = upgradeContract({
    from: serviceV1,
    version: 2,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'serviceV2' }),
  });

  it.effect.each([
    {
      evaluatedBy: 'aggregateV2',
      contract: aggregateV2,
      command: aggregateCommand,
    },
    {
      evaluatedBy: 'aggregateV1',
      contract: aggregateV1,
      command: { ...aggregateCommand, aggregateVersion: 2, contractVersion: 2 },
    },
  ])(
    'preserves the scheduled payload for $evaluatedBy',
    ({ contract, command, evaluatedBy }) =>
      Effect.gen(function* () {
        const { readDb: db } = yield* openTestDb({});
        const { result } = yield* contract.evaluate({
          command,
          db,
        });
        expect(result).toEqual({ ...admitted.payload, evaluatedBy });
      }),
  );

  it.effect.each([
    { evaluatedBy: 'serviceV2', contract: serviceV2, command: serviceCommand },
    {
      evaluatedBy: 'serviceV1',
      contract: serviceV1,
      command: { ...serviceCommand, serviceVersion: 2, contractVersion: 2 },
    },
  ])(
    'preserves the scheduled payload for $evaluatedBy',
    ({ contract, command, evaluatedBy }) =>
      Effect.gen(function* () {
        const { readDb: db } = yield* openTestDb({});
        const { result } = yield* contract.evaluate({
          command,
          db,
        });
        expect(result).toEqual({ ...admitted.payload, evaluatedBy });
      }),
  );
});

describe('Portable extension sources', () => {
  const release = makeContract({
    definition: releaseService,
    version: 1,
    payload: {},
  });
  const owner = makeService({
    definition: defineService({ name: 'promotion' }),
    version: 1,
    models: {},
    contracts: { release },
    extensions: {
      release: makeServiceContractExtension(release, {
        models: {},
        operations: {},
        program: () => Effect.void,
      }),
    },
  });
  const spec = makeReleaseSpec(owner);
  const source = spec.contracts.release![1]!;
  const continuation = { commandName: 'release', version: 1 };
  const external = {
    responseJsonSchema: {},
    continuation,
  };

  it('accepts an ordinary source', () => {
    expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
  });

  it.each([
    { name: 'missing source', versions: {} },
    {
      name: 'wrong name',
      versions: { 1: { ...source, commandName: 'other' } },
    },
    { name: 'wrong version', versions: { 1: { ...source, version: 2 } } },
    { name: 'external source', versions: { 1: { ...source, external } } },
  ])('rejects a $name in ReleaseSpec', ({ versions }) => {
    const invalid = { ...spec, contracts: { release: versions } };
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      'Extension source must match an exact ordinary contract in its owner release',
    );
  });

  it('rejects a source version the owner did not select', () => {
    const invalid = structuredClone(spec);
    if (!('service' in invalid)) throw new Error('Expected a Service release');
    Reflect.set(invalid.service.contracts, 'release', 2);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      'Extension source must match an exact ordinary contract in its owner release',
    );
  });
});

describe('Agent-only owner declarations', () => {
  const promotion = defineService({ name: 'promotion' });
  const previous = makeContract({ definition: releaseService, ...initial });
  const release = upgradeContract({ from: previous, version: 2 });
  const owner = makeService({
    definition: promotion,
    version: 1,
    models: {},
    contracts: { release },
  });
  const system = makeSystem({
    name: 'shop',
    aggregates: {},
    services: { promotion: { releases: { 1: owner } } },
  });
  const local = Schema.decodeUnknownSync(ReleaseSpecSchema)(
    makeReleaseSpec(owner),
  );
  const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
    makeSystemSpec({ system }),
  );

  it('registers the current version for execution without an explicit grant', () => {
    expect(owner.contracts).not.toHaveProperty('release');
    expect(owner.scheduled.release).toBe(release);
    expect(local).toHaveProperty('service.contracts.release', 2);
    expect(local).not.toHaveProperty('service.trustedContracts.release');
    expect(spec.services.promotion!.releases[1]!.contracts).toEqual({
      release: 2,
    });
    expect(spec.services.promotion!.releases[1]).not.toHaveProperty(
      'trustedContracts.release',
    );
  });

  it.each([
    {
      name: 'a trusted patch with a scheduled implementation',
      patch: { contracts: { release } },
      error: 'Agent-only implementations must be patched in scheduled',
    },
    {
      name: 'a scheduled patch with an ordinary implementation',
      patch: {
        scheduled: {
          release: makeContract({
            definition: releaseService,
            version: 1,
            payload: {},
          }),
        },
      },
      error: 'Scheduled registrations require an Agent-only contract',
    },
  ])('refuses $name', ({ patch, error }) => {
    expect(() =>
      Reflect.apply(upgradeService, undefined, [
        {
          branchFrom: owner,
          version: 2,
          ...patch,
        },
      ]),
    ).toThrow(error);
  });

  it('refuses a portable trusted grant for a scheduled implementation', () => {
    const invalid = structuredClone(local);
    if (!('service' in invalid)) throw new Error('Expected a Service release');
    Reflect.set(invalid.service.trustedContracts, 'release', 2);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      'Trusted contract grant requires an ordinary invocation contract',
    );
  });

  it.each([
    { name: 'ReleaseSpec', versions: local.contracts.release! },
    {
      name: 'SystemSpec',
      versions: spec.services.promotion!.contractVersions.release!,
    },
  ])('preserves both resource declarations in $name', ({ versions }) => {
    const expected = { agentResource: resource };
    expect(versions).toMatchObject({ 1: expected, 2: expected });
  });

  const extensions = {
    release: {
      sourceVersion: 2,
      models: {},
      operations: [],
      commandOperations: {},
    },
  };
  it('rejects an Agent-only extension source in SystemSpec', () => {
    const invalid = structuredClone(spec);
    Reflect.set(
      invalid.services.promotion!.releases[1]!,
      'extensions',
      extensions,
    );
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(invalid)).toThrow(
      'Extension source must match an exact ordinary contract in its owner release',
    );
  });

  it('rejects an Agent-only extension source in ReleaseSpec', () => {
    const invalid = structuredClone(local);
    if (!('service' in invalid)) throw new Error('Expected a Service release');
    Reflect.set(invalid.service, 'extensions', extensions);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      'Extension source must match an exact ordinary contract in its owner release',
    );
  });

  it('refuses a renamed resource in SystemSpec', () => {
    const invalid = structuredClone(spec);
    Reflect.set(
      invalid.services.promotion!.contractVersions.release![2]!,
      'agentResource',
      { ...resource, name: 'other' },
    );
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(invalid)).toThrow(
      /new contract name/,
    );
  });

  const continuation = { commandName: 'release', version: 1 };
  it.each([
    { key: 'payloadShape', value: {} },
    {
      key: 'external',
      value: {
        responseJsonSchema: {},
        continuation,
      },
    },
  ])('rejects incompatible $key in ReleaseSpec', ({ key, value }) => {
    const invalid = structuredClone(local);
    Reflect.set(invalid.contracts.release![1]!, key, value);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      /Agent-only/,
    );
  });

  it('requires a new name when a Service switches from ordinary to Agent-only', () => {
    const ordinary = makeContract({
      definition: releaseService,
      version: 1,
      payload: {},
    });
    const first = makeService({
      definition: promotion,
      version: 1,
      models: {},
      contracts: { release: ordinary },
    });
    const scheduled = {
      release: makeContract({
        definition: releaseService,
        version: 2,
        resource,
      }),
    };
    expect(() =>
      upgradeService({
        branchFrom: first,
        version: 2,
        scheduled,
      }),
    ).toThrow('Contract "release" cannot be both trusted and scheduled');
    const second = upgradeService({
      branchFrom: first,
      version: 2,
      contracts: { release: null },
      scheduled,
    });
    expect(() =>
      makeSystem({
        name: 'shop',
        aggregates: {},
        services: { promotion: { releases: { 1: first, 2: second } } },
      }),
    ).toThrow(/new contract name/);
    expect(ordinary.next).toBeUndefined();
  });

  it('rejects restarting the Agent-only lineage across Service releases', () => {
    const firstContract = makeContract({
      definition: releaseService,
      ...initial,
    });
    const first = makeService({
      definition: promotion,
      version: 1,
      models: {},
      contracts: { release: firstContract },
    });
    const second = upgradeService({
      branchFrom: first,
      version: 2,
      scheduled: {
        release: makeContract({
          definition: releaseService,
          version: 2,
          resource,
        }),
      },
    });
    expect(() =>
      makeSystem({
        name: 'shop',
        aggregates: {},
        services: { promotion: { releases: { 1: first, 2: second } } },
      }),
    ).toThrow(/disconnected/i);
    expect(firstContract.next).toBeUndefined();
  });

  it('requires a new name when an Aggregate switches resources with the same ID prefix', () => {
    const definition = defineAggregateContract('release');
    const bookings = defineAggregate({ name: 'bookings' });
    const first = makeAggregate({
      definition: bookings,
      version: 1,
      actors: {},
      contracts: {
        release: makeContract({ definition, version: 1, resource }),
      },
    });
    const second = upgradeAggregate({
      version: 2,
      actors: {},
      branchFrom: first,
      scheduled: {
        release: makeContract({
          definition,
          version: 2,
          resource: { ...resource, name: 'other' },
        }),
      },
    });
    expect(() =>
      makeSystem({
        name: 'shop',
        aggregates: { bookings: { releases: { 1: first, 2: second } } },
      }),
    ).toThrow(/new contract name/);
  });
});

it('patches operations and failures by key without mutating the earlier contract', () => {
  const stale = ContractError.schema({ code: 'stale' });
  const busy = ContractError.schema({ code: 'busy' });
  const send = makeContract({
    definition: defineServiceContract('deliver'),
    version: 1,
    payload: {},
    failures: { stale },
    operations: { create: receiptV1.operations.create },
  });
  const retry = upgradeContract({ from: send, version: 2, failures: { busy } });
  expect(retry.failures.stale).toBe(stale);
  expect(retry.failures.busy).toBe(busy);
  const cancel = upgradeContract({
    from: retry,
    version: 3,
    failures: { busy: null },
    operations: { create: null },
  });
  expect(cancel.failures).toEqual({ stale });
  expect(cancel.operations).toEqual({});
  expect(retry.operations.create).toBe(receiptV1.operations.create);
  expect(send.failures).toEqual({ stale });
});

it('refuses to remove declarations the release did not grant', () => {
  const deliver = makeContract({
    definition: defineServiceContract('deliver'),
    version: 1,
    payload: {},
  });
  const owner = makeService({
    definition: defineService({ name: 'mail' }),
    version: 1,
    models: {},
    actors: {
      operator: makeActor({
        definition: defineServiceActor({ name: 'operator' }),
        version: 1,
        db: makeQueryDbVersion({ models: {} }),
        selections: {},
        authentication: {
          identity: makeIdentity({ userId: primitives.text() }),
          credentialsSchema: Schema.String,
          authenticate: () => Effect.die('unused'),
        },
        contracts: { deliver },
      }),
    },
  });
  expect(() =>
    Reflect.apply(upgradeService, undefined, [
      { branchFrom: owner, version: 2, actors: { missing: null } },
    ]),
  ).toThrow('Cannot remove unknown declaration "missing"');
  expect(() =>
    Reflect.apply(upgradeService, undefined, [
      { branchFrom: owner, version: 2, contracts: { deliver: null } },
    ]),
  ).toThrow('Cannot remove unknown declaration "deliver"');
  expect(owner.contracts).not.toHaveProperty('deliver');
  expect(owner.actors.operator.contracts.deliver).toBe(deliver);
});

it('requires a replacement program when a recorded operation is withdrawn', () => {
  const send = makeContract({
    definition: defineServiceContract('deliver'),
    version: 1,
    payload: {},
    operations: { create: receiptV1.operations.create },
    program: ({ operations }) =>
      operations.create({
        resourceId: 'rcp_1',
        attributes: {
          recipient: 'guest@example.com',
          deliveryState: 'pending',
          providerReference: null,
          failureMessage: null,
          continuationCommandId: null,
        },
      }),
  });
  expect(() =>
    upgradeContract({ from: send, version: 2, operations: { create: null } }),
  ).toThrow('Inherited program on deliver requires operation create');
  expect(send.next).toBeUndefined();
  expect(send.operations.create).toBe(receiptV1.operations.create);
  const next = upgradeContract({
    from: send,
    version: 2,
    operations: { create: null },
    program: () => Effect.void,
  });
  expect(next.operations).toEqual({});
  expect(next.previous).toBe(send);
});

it('requires replacement callbacks before withdrawing a failure', () => {
  const stale = ContractError.schema({ code: 'stale' });
  const reserve = makeContract({
    definition: defineServiceContract('reserve'),
    version: 1,
    resource,
    failures: { stale },
    guard: ({ failures }) => Effect.fail(failures.stale.make()),
    program: ({ failures }) => Effect.fail(failures.stale.make()),
  });
  expect(() =>
    upgradeContract({ from: reserve, version: 2, failures: { stale: null } }),
  ).toThrow('Inherited guard on reserve requires failure stale');
  expect(reserve.next).toBeUndefined();
  expect(() =>
    upgradeContract({
      from: reserve,
      version: 2,
      failures: { stale: null },
      guard: () => Effect.void,
    }),
  ).toThrow('Inherited program on reserve requires failure stale');
  expect(reserve.next).toBeUndefined();
  expect(reserve.failures.stale).toBe(stale);
  const next = upgradeContract({
    from: reserve,
    version: 2,
    failures: { stale: null },
    guard: () => Effect.void,
    program: () => Effect.void,
  });
  expect(next.failures).toEqual({});
});

it('rejects an inherited Service guard after removing its grant or a required failure', () => {
  const stale = ContractError.schema({ code: 'stale' });
  const reserve = makeContract({
    definition: defineServiceContract('reserve'),
    version: 1,
    payload: {},
    failures: { stale },
  });
  const guard = () => Effect.void;
  const reader = makeActor({
    definition: defineServiceActor({ name: 'reader' }),
    version: 1,
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.String,
      authenticate: ({ credentials }) =>
        Effect.succeed({ identity: { userId: credentials }, claims: {} }),
    },
    exposedModels: {},
    session: {},
    db: makeQueryDbVersion({ models: {} }),
    selections: {},
    contracts: { reserve },
    guards: { reserve: guard },
  });
  const next = upgradeContract({
    from: reserve,
    version: 2,
    failures: { stale: null },
  });
  expect(() =>
    upgradeActor({ from: reader, contracts: { reserve: next } }),
  ).toThrow(
    'Inherited guard reader.reserve requires its original failure stale',
  );
  const deprecated = upgradeActor({
    from: reader,
    deprecated: { contracts: { reserve } },
  });
  expect(deprecated.guards.reserve).toBe(guard);
  expect(() =>
    upgradeActor({
      from: deprecated,
      deprecated: { contracts: { reserve: null } },
    }),
  ).toThrow('Inherited guard reader.reserve requires its original grant');
  const withdrawn = upgradeActor({
    from: deprecated,
    deprecated: { contracts: { reserve: null } },
    guards: { reserve: null },
  });
  expect(withdrawn.guards).toEqual({});
  expect(withdrawn.contracts).toEqual({});
  expect(reader.guards.reserve).toBe(guard);
  expect(reader.contracts.reserve).toBe(reserve);
});
