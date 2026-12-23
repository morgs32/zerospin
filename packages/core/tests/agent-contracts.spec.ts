import { it } from '@effect/vitest';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import type { AgentCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { evaluatePreparedContract } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeAggregateAgentContractRelease } from '@zerospin/core/contracts/make/makeAggregateAgentContractRelease';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceAgentContractRelease } from '@zerospin/core/contracts/make/makeServiceAgentContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { upgradeAggregateAgentContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateAgentContractRelease';
import { upgradeAggregateContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateContractRelease';
import { upgradeServiceAgentContractRelease } from '@zerospin/core/contracts/make/upgradeServiceAgentContractRelease';
import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { encodeContractResult } from '@zerospin/core/contracts/resultCodec';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { defineModel } from '@zerospin/core/models/defineModel';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { ContractError } from '@zerospin/error';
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
        const release = makeServiceAgentContractRelease(releaseService, {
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
                },
              });
            }),
        });
        const { readDb: db } = yield* openTestDb({ receipt: receiptV1 });
        const { result, operations } = yield* release.evaluate({
          command: serviceCommand,
          claims: null,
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
      const release = makeServiceAgentContractRelease(releaseService, initial);
      const { readDb: db } = yield* openTestDb({});
      const exit = yield* Effect.exit(
        release.evaluate({
          command: { ...serviceCommand, payload },
          claims: null,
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
      command: { ...serviceCommand, kind: 'system' },
      claims: null,
    },
    {
      reason: 'claims-bearing Agent command',
      command: { ...serviceCommand, claims: {} },
      claims: null,
    },
    {
      reason: 'claims-bearing Agent input',
      command: serviceCommand,
      claims: { userId: 'member' },
    },
  ] as const)(
    'refuses a $reason before calling the program',
    ({ command, claims }) =>
      Effect.gen(function* () {
        let calls = 0;
        const release = makeServiceAgentContractRelease(releaseService, {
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
            claims,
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
      const contract = makeServiceAgentContractRelease(releaseService, {
        ...initial,
        program: () =>
          Effect.sync(() => {
            calls++;
          }),
      });
      const { readDb: db } = yield* openTestDb({});
      const invocation = yield* prepareServiceInvocation({
        contract,
        command: serviceCommand,
        claims: { userId: 'member' },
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
    const release = makeServiceAgentContractRelease(releaseService, initial);
    const known = Schema.is(release.knownCommandSchema);
    expect(known(serviceCommand)).toBe(true);
    expect(known({ ...serviceCommand, kind: 'system' })).toBe(false);
    expect(known({ ...serviceCommand, claims: {} })).toBe(false);
  });

  const expire = makeAggregateAgentContractRelease(releaseAggregate, {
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
        claims: null,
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
          claims: null,
          db,
        }),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { scope: 'contract', code: 'reservation-stale' },
      });
    }),
  );

  const ordinaryService = makeServiceContractRelease(releaseService, {
    version: 1,
    payload: {},
  });
  const ordinaryAggregate = makeAggregateContractRelease(releaseAggregate, {
    version: 1,
    payload: {},
  });
  const agentService = makeServiceAgentContractRelease(releaseService, initial);
  const agentAggregate = makeAggregateAgentContractRelease(
    releaseAggregate,
    initial,
  );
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
      upgrade: upgradeServiceAgentContractRelease,
      previous: ordinaryService,
    },
    {
      name: 'ordinary Aggregate to Agent',
      upgrade: upgradeAggregateAgentContractRelease,
      previous: ordinaryAggregate,
    },
    {
      name: 'Agent to ordinary Service',
      upgrade: upgradeServiceContractRelease,
      previous: agentService,
    },
    {
      name: 'Agent to ordinary Aggregate',
      upgrade: upgradeAggregateContractRelease,
      previous: agentAggregate,
    },
  ])('rejects $name without attaching a successor', ({ upgrade, previous }) => {
    expect(() =>
      Reflect.apply(upgrade, undefined, [previous, { version: 2 }]),
    ).toThrow(/new contract name/);
    expect(previous.next).toBeUndefined();
  });

  it('rejects a decreasing version before attaching the successor', () => {
    const second = makeAggregateAgentContractRelease(releaseAggregate, {
      version: 2,
      resource,
    });
    expect(() =>
      upgradeAggregateAgentContractRelease(second, { version: 1 }),
    ).toThrow(/higher version/);
    expect(second.next).toBeUndefined();
  });

  it('refuses an authored payload even when it is supplied indirectly', () => {
    expect(() =>
      Reflect.apply(makeAggregateAgentContractRelease, undefined, [
        releaseAggregate,
        { ...initial, payload: {} },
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
    const release = makeServiceAgentContractRelease(releaseService, initial);
    expect(() =>
      upgradeServiceAgentContractRelease(release, { version: 2, [key]: value }),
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
  const aggregateV1 = makeAggregateAgentContractRelease(releaseAggregate, {
    ...props,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'aggregateV1' }),
  });
  const aggregateV2 = upgradeAggregateAgentContractRelease(aggregateV1, {
    version: 2,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'aggregateV2' }),
  });
  const serviceV1 = makeServiceAgentContractRelease(releaseService, {
    ...props,
    program: ({ payload }) =>
      Effect.succeed({ ...payload, evaluatedBy: 'serviceV1' }),
  });
  const serviceV2 = upgradeServiceAgentContractRelease(serviceV1, {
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
          claims: null,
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
          claims: null,
          db,
        });
        expect(result).toEqual({ ...admitted.payload, evaluatedBy });
      }),
  );
});

describe('Portable extension sources', () => {
  const release = makeServiceContractRelease(releaseService, {
    version: 1,
    payload: {},
    claims: Schema.Struct({ userId: Schema.String }),
  });
  const owner = makeServiceRelease(defineService({ name: 'promotion' }), {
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
    onSuccess: continuation,
    onFailure: continuation,
  };

  it('accepts an ordinary source with claims', () => {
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
      /Extension source.*ordinary/,
    );
  });

  it('rejects a source version the owner did not select', () => {
    const invalid = structuredClone(spec);
    if (!('service' in invalid)) throw new Error('Expected a Service release');
    Reflect.set(invalid.service.contracts, 'release', 2);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      /Extension source.*ordinary/,
    );
  });
});

describe('Agent-only owner declarations', () => {
  const promotion = defineService({ name: 'promotion' });
  const previous = makeServiceAgentContractRelease(releaseService, initial);
  const release = upgradeServiceAgentContractRelease(previous, { version: 2 });
  const owner = makeServiceRelease(promotion, {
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

  it('registers the current version in the owner inventory', () => {
    expect(spec.services.promotion!.releases[1]!.contracts).toEqual({
      release: 2,
    });
  });

  it.each([
    { name: 'ReleaseSpec', versions: local.contracts.release! },
    {
      name: 'SystemSpec',
      versions: spec.services.promotion!.contractVersions.release!,
    },
  ])('preserves both resource declarations in $name', ({ versions }) => {
    const expected = { agentResource: resource, claimsJsonSchema: null };
    expect(versions).toMatchObject({ 1: expected, 2: expected });
  });

  const extensions = {
    release: { sourceVersion: 2, models: {}, operations: [] },
  };
  it('rejects an Agent-only extension source in SystemSpec', () => {
    const invalid = structuredClone(spec);
    Reflect.set(
      invalid.services.promotion!.releases[1]!,
      'extensions',
      extensions,
    );
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(invalid)).toThrow(
      /Extension source.*ordinary/,
    );
  });

  it('rejects an Agent-only extension source in ReleaseSpec', () => {
    const invalid = structuredClone(local);
    if (!('service' in invalid)) throw new Error('Expected a Service release');
    Reflect.set(invalid.service, 'extensions', extensions);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      /Extension source.*ordinary/,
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
    { key: 'claimsJsonSchema', value: {} },
    {
      key: 'external',
      value: {
        responseJsonSchema: {},
        onSuccess: continuation,
        onFailure: continuation,
      },
    },
  ])('rejects incompatible $key in ReleaseSpec', ({ key, value }) => {
    const invalid = structuredClone(local);
    Reflect.set(invalid.contracts.release![1]!, key, value);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(invalid)).toThrow(
      /Agent-only/,
    );
  });

  it.each([
    {
      name: 'switching an ordinary command to Agent-only',
      firstContract: makeServiceContractRelease(releaseService, {
        version: 1,
        payload: {},
      }),
      error: /new contract name/,
    },
    {
      name: 'restarting the Agent-only lineage',
      firstContract: makeServiceAgentContractRelease(releaseService, initial),
      error: /disconnected/i,
    },
  ])('rejects $name across Service releases', ({ firstContract, error }) => {
    const first = makeServiceRelease(promotion, {
      version: 1,
      models: {},
      contracts: { release: firstContract },
    });
    const second = makeServiceRelease(promotion, {
      version: 2,
      models: {},
      branchFrom: first,
      contracts: {
        release: makeServiceAgentContractRelease(releaseService, {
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
    ).toThrow(error);
    expect(firstContract.next).toBeUndefined();
  });

  it('requires a new name when an Aggregate switches resources with the same ID prefix', () => {
    const definition = defineAggregateContract('release');
    const bookings = defineAggregate({ name: 'bookings' });
    const first = makeAggregateRelease(bookings, {
      version: 1,
      actors: {},
      contracts: {
        release: makeAggregateAgentContractRelease(definition, {
          version: 1,
          resource,
        }),
      },
    });
    const second = makeAggregateRelease(bookings, {
      version: 2,
      actors: {},
      branchFrom: first,
      contracts: {
        release: makeAggregateAgentContractRelease(definition, {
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
