import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { assembleOwnerContracts } from '@zerospin/core/declaration/assembleOwnerContracts';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { makeOwnerReleaseLayerProvider } from '@zerospin/core/execution/provideReleaseLayer';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { applyInverseOperationTx } from '@zerospin/core/models/applyInverseOperationTx';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { evaluateServiceSessionCommandTx } from '@zerospin/core/serviceSession/evaluateServiceSessionCommandTx';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { replayAggregateCommandTx } from '@zerospin/core/sessionExecution/replayAggregateCommandTx';
import { replayServiceCommandTx } from '@zerospin/core/sessionExecution/replayServiceCommandTx';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystem } from '@zerospin/core/system/types';
import type { IQueuedHarnessWork } from '@zerospin/core/testing/systemHarness/executionTypes';
import { makeHarnessExecutor } from '@zerospin/core/testing/systemHarness/makeHarnessExecutor';
import { makeHarnessStores } from '@zerospin/core/testing/systemHarness/makeHarnessStores';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { makeHarnessAgents } from '@zerospin/core/testing/systemHarness/reconcileHarnessAgents';
import { runHarnessExternal } from '@zerospin/core/testing/systemHarness/runHarnessExternal';
import { makeZerospinError } from '@zerospin/error';
import { CuidFactory, encodeShape, primitives } from '@zerospin/shapes';
import { Context, Effect, Exit, Layer, Schema } from 'effect';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { ReceiptDelivery } from './fixtures/receipts/ReceiptDelivery.ts';
import { receiptsServiceReleaseV1 as release } from './fixtures/receipts/receiptsServiceReleaseV1.ts';
import {
  receiptsService,
  receiptV1,
  sendExternalReceiptDefinitionV1,
} from './fixtures/receipts/receiptV1.ts';
import { requestReceiptV1 } from './fixtures/receipts/requestReceiptV1.ts';
import {
  recordReceiptDelivery,
  sendExternalReceiptV1,
} from './fixtures/receipts/sendExternalReceiptV1.ts';

const { models } = release;
const address = { serviceName: 'receipts', serviceVersion: 1 } as const;
const payload = {
  receiptId: 'rcp_one',
  recipient: 'reader@example.com',
} as const;
const pending = {
  recipient: payload.recipient,
  deliveryState: 'pending',
  providerReference: null,
  failureMessage: null,
} as const;
const recordedAt = new Date('2026-10-17T12:00:00Z');
const receiptsSystem = { name: 'receipts', aggregates: {} } as const;
const system = makeSystem({
  ...receiptsSystem,
  services: { receipts: { releases: { 1: release } } },
});
const systemCall = {
  ...address,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
  contractVersion: 1,
} as const;
const receiptQuery = {
  ...address,
  query: makeQueryDbVersion({ models }).findMany(receiptV1),
};

describe('Receipt delivery', () => {
  const failed = {
    deliveryState: 'failed',
    providerReference: null,
    failureMessage: 'External request ended without a usable response',
  };
  const sent = {
    deliveryState: 'sent',
    providerReference: 'mail_one',
    failureMessage: null,
  };
  const success = Effect.succeed({ reference: 'mail_one' });
  const failure = Effect.fail(
    makeZerospinError({
      code: 'receipt-delivery-unavailable',
      message: 'Mail provider unavailable',
    }),
  );
  const excess = Effect.succeed({ reference: 'delivered', undeclared: true });
  const openDelivery = Effect.fn(function* (
    response: typeof success | typeof failure,
  ) {
    const deliver = vi.fn(() => response);
    const harness = yield* makeSystemHarness({
      system,
      layer: () => Layer.succeed(ReceiptDelivery, deliver),
    });
    const read = harness.systemApi.executeServiceQuery(receiptQuery);
    return { harness, deliver, read };
  });

  it.effect.each([
    { provider: 'success', response: success, expected: sent },
    { provider: 'failure', response: failure, expected: failed },
    { provider: 'undeclared fields', response: excess, expected: failed },
  ])(
    'commits pending before dispatch and records provider $provider',
    ({ response, expected }) =>
      Effect.gen(function* () {
        const { harness, deliver, read } = yield* openDelivery(response);
        expect(
          yield* harness.push({
            ...systemCall,
            id: 'cmd_request',
            commandName: 'requestReceipt',
            payload,
          }),
        ).toBeUndefined();
        expect(yield* read).toMatchObject([
          { id: payload.receiptId, ...pending },
        ]);
        expect(deliver).not.toHaveBeenCalled();
        yield* harness.flush();
        expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
        expect(yield* read).toMatchObject([
          { id: payload.receiptId, recipient: payload.recipient, ...expected },
        ]);
      }),
  );

  it.effect(
    'rejects a forged recorded source at the harness push boundary',
    () =>
      Effect.gen(function* () {
        const { harness, deliver, read } = yield* openDelivery(success);
        const refusal = yield* Effect.flip(
          harness.push({
            ...systemCall,
            id: 'cmd_forged',
            commandName: 'requestReceipt',
            payload,
            origin: 'recorded',
            source: 'dispatcher',
            sourceIndex: 1,
            operationIndex: 0,
          }),
        );
        expect(refusal.code).toBe('system-harness-command-forbidden');
        expect(yield* read).toEqual([]);
        yield* harness.flush();
        expect(deliver).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    'numbers work per Chain and across shared and extension operations',
    () =>
      Effect.gen(function* () {
        const copy = makeServiceContractExtension(requestReceiptV1, {
          models: {},
          operations: {
            copy: sendExternalReceiptDefinitionV1.externalOperation,
          },
          program: Effect.fn(function* ({ payload, operations }) {
            yield* operations.copy({ payload });
          }),
        });
        const owner = makeService({
          definition: defineService({ name: 'copies' }),
          version: 1,
          models,
          layer: Layer.succeed(ReceiptDelivery, () =>
            Effect.die('Unexpected provider call'),
          ),
          actors: { system: release.actors.system },
          contracts: { recordReceiptDelivery },
          external: { sendExternalReceipt: sendExternalReceiptV1 },
          extensions: { requestReceipt: copy },
        });
        const ping = makeContract({
          definition: defineServiceContract('ping'),
          version: 1,
          payload: {},
          program: () => Effect.void,
        });
        const other = makeService({
          definition: defineService({ name: 'other' }),
          version: 1,
          models: {},
          actors: {
            system: makeActor({
              definition: defineServiceActor({ name: 'system' }),
              version: 1,
              db: makeQueryDbVersion({ models: {} }),
              selections: {},
              contracts: { ping },
            }),
          },
        });
        const system = makeSystem({
          ...receiptsSystem,
          services: {
            other: { releases: { 1: other } },
            copies: { releases: { 1: owner } },
          },
        });
        const queue: IQueuedHarnessWork[] = [];
        const executor = makeHarnessExecutor({
          system,
          stores: yield* makeHarnessStores(system),
          agents: yield* makeHarnessAgents(system),
          readAggregateApi: () => Effect.die('Unexpected Aggregate read'),
          queue,
          countExecution: () => Effect.void,
          provideReleaseLayer: makeOwnerReleaseLayerProvider(
            yield* Effect.scope,
          ),
        });
        yield* executor.execute({
          ...systemCall,
          id: 'cmd_original',
          serviceName: 'other',
          commandName: 'ping',
          payload: {},
        });
        yield* executor.execute({
          ...systemCall,
          id: 'cmd_copy',
          serviceName: 'copies',
          commandName: 'requestReceipt',
          payload,
        });
        expect(queue).toMatchObject([
          {
            sourceIndex: 1,
            externalOrigin: { parentCommandId: 'cmd_copy', operationIndex: 1 },
          },
          {
            sourceIndex: 1,
            externalOrigin: { parentCommandId: 'cmd_copy', operationIndex: 2 },
          },
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provideContext(Context.makeUnsafe<unknown>(new Map())),
      ),
  );
  it.effect.each([
    { commandName: 'sendExternalReceipt', input: payload },
    {
      commandName: 'requestReceipt',
      input: { ...payload, recipient: 'other@example.com' },
      id: 'cmd_request' as const,
      expected: { code: 'system-harness-command-identity-conflict' },
    },
    {
      commandName: 'recordReceiptDelivery',
      input: { ...payload, providerReference: 'forged', failureMessage: null },
    },
  ])('refuses a forbidden or conflicting push to $commandName', row =>
    Effect.gen(function* () {
      const { harness, deliver, read } = yield* openDelivery(success);
      yield* harness.push({
        ...systemCall,
        id: 'cmd_request',
        commandName: 'requestReceipt',
        payload,
      });
      const before = yield* read;
      expect(before).toMatchObject([{ id: payload.receiptId, ...pending }]);
      const {
        commandName,
        input,
        id = 'cmd_direct',
        expected = {
          code: 'system-harness-command-forbidden',
          message: `No actor grant for ${commandName}@1`,
        },
      } = row;
      const command = {
        ...systemCall,
        id,
        commandName,
        payload: input,
      } as const;
      expect(yield* Effect.flip(harness.push(command))).toMatchObject(expected);
      expect(deliver).not.toHaveBeenCalled();
      expect(yield* read).toEqual(before);
      yield* harness.flush();
      expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
    }),
  );

  const spec = makeSystemSpec({ system });
  const decode = Schema.decodeUnknownSync(SystemSpecSchema);
  it('preserves exact grant identities and portable versions', () => {
    expect(release.contracts.requestReceipt).toBe(requestReceiptV1);
    expect(release.contracts.sendExternalReceipt).toBe(sendExternalReceiptV1);
    const portable = spec.services.receipts!.releases[1]!;
    expect(spec.services.receipts!.actorVersions.system![1]!.contracts).toEqual(
      { requestReceipt: 1 },
    );
    expect(portable.external).toEqual({ sendExternalReceipt: 1 });
  });

  it('requires the portable System grant registry', () => {
    const invalid = structuredClone(spec);
    Reflect.deleteProperty(invalid.services.receipts!.actorVersions, 'system');
    expect(() => decode(invalid)).toThrow(/system/);
  });

  const systemKind = 'Invalid Actor contract version';
  const externalKind =
    'External grant contract has incompatible contract metadata';
  const bound = 'Invalid Actor contract version';
  const indirect =
    'Continuation contracts cannot have direct invocation grants';
  const required = 'External operation must match the owner external grant';
  it.each([
    [
      'external System grant',
      { system: { sendExternalReceipt: 1 } },
      systemKind,
    ],
    ['direct continuation', { system: { recordReceiptDelivery: 1 } }, indirect],
    ['wrong version', { system: { requestReceipt: 2 } }, bound],
    [
      'ordinary external grant',
      { external: { requestReceipt: 1 } },
      externalKind,
    ],
    ['missing external grant', { external: {} }, required],
  ] as const)(
    'refuses portable metadata with %s',
    (_issue, changed, message) => {
      const invalid = structuredClone(spec);
      if ('system' in changed) {
        Object.assign(invalid.services.receipts!.actorVersions.system![1]!, {
          contracts: changed.system,
        });
      } else {
        Object.assign(invalid.services.receipts!.releases[1]!, changed);
      }
      expect(() => decode(invalid)).toThrow(message);
    },
  );
});

describe('Service contract evaluation', () => {
  it.effect('defers portable schema compilation until makeSystemSpec', () =>
    Effect.gen(function* () {
      const project = vi.fn(() => ({}));
      const nativeResult = Schema.Struct({
        value: Schema.declare(
          (value: unknown): value is string => value === 'native',
        ),
        kind: Schema.String.check(
          Schema.makeFilter(() => true, { toJsonSchema: project }),
        ),
      });
      const result = { value: 'native', kind: 'native' };
      const contract = makeContract({
        definition: defineServiceContract('readNative'),
        version: 1,
        payload: {},
        result: nativeResult,
        program: () => Effect.succeed(result),
      });
      const release = makeService({
        definition: receiptsService,
        version: 1,
        models: {},
        actors: {
          system: makeActor({
            definition: defineServiceActor({ name: 'system' }),
            version: 1,
            db: makeQueryDbVersion({ models: {} }),
            selections: {},
            contracts: { readNative: contract },
          }),
        },
      });
      const system = makeSystem({
        ...receiptsSystem,
        services: { receipts: { releases: { 1: release } } },
      });
      const { readDb } = yield* openTestDb({});
      const evaluated = yield* contract.evaluate({
        command: {
          ...systemCall,
          id: 'cmd_test',
          commandName: 'readNative',
          payload: {},
        },
        db: readDb,
      });
      expect(evaluated.result).toEqual({ value: 'native', kind: 'native' });
      for (const declaration of [contract, release, system]) {
        expect(declaration).not.toHaveProperty('spec');
        expect(Object.isFrozen(declaration)).toBe(false);
      }
      expect(project).not.toHaveBeenCalled();
      makeSystemSpec({ system });
      expect(project).toHaveBeenCalled();
      expect(
        Schema.is(nativeResult)({ value: 'different', kind: 'native' }),
      ).toBe(false);
    }),
  );

  function prepareUpgrade() {
    const original = makeContract({
      definition: defineServiceContract('versionedCommand'),
      version: 1,
      payload: { name: primitives.text() },
    });
    const adapt = vi.fn((name: string) =>
      Effect.succeed({ name, suffix: 'new' }),
    );
    const guard = vi.fn(() => Effect.void);
    const upgraded = upgradeContract({
      from: original,
      version: 2,
      payload: { suffix: primitives.text() },
      up: ({ payload }) => adapt(payload.name),
      guard,
    });
    return { original, upgraded, adapt, guard };
  }

  it.effect('decodes and adapts the original command exactly once', () =>
    Effect.gen(function* () {
      const { original, upgraded, adapt, guard } = prepareUpgrade();
      const command = {
        ...systemCall,
        id: 'cmd_test',
        commandName: 'versionedCommand',
        payload: { name: 'original' },
      } as const;
      const { readDb } = yield* openTestDb({});
      yield* upgraded.evaluate({ command, db: readDb });
      const payload = { name: 'original', suffix: 'new' };
      expect(adapt).toHaveBeenCalledExactlyOnceWith('original');
      expect(guard).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ payload }),
      );
      expect(Schema.is(upgraded.knownCommandSchema)(command)).toBe(true);
      expect(
        Schema.is(original.knownCommandSchema)({
          ...command,
          contractVersion: 2,
          payload,
        }),
      ).toBe(false);
    }),
  );

  it.effect('refuses malformed original payloads before adaptation', () =>
    Effect.gen(function* () {
      const { upgraded, adapt, guard } = prepareUpgrade();
      const { readDb } = yield* openTestDb({});
      const invalid = yield* upgraded
        .evaluate({
          command: {
            ...systemCall,
            id: 'cmd_test',
            commandName: 'versionedCommand',
            payload: {},
          },
          db: readDb,
        })
        .pipe(Effect.flip);
      expect(invalid).toMatchObject({
        code: 'validate-command-payload-failed',
      });
      expect(adapt).not.toHaveBeenCalled();
      expect(guard).not.toHaveBeenCalled();
    }),
  );
});

describe('Optimistic receipt operations', () => {
  const actor = { actorName: 'reader', actorVersion: 1 } as const;
  const session = {
    systemName: 'receipts',
    ...actor,
    sessionName: 'receipt',
    models,
  } as const;
  const lock = {
    sessionName: 'receipt',
    models: { receipt: { modelName: 'receipt', version: 1 } },
  };
  const create = receiptV1.operations.create;
  const send = sendExternalReceiptDefinitionV1.externalOperation;

  it.effect('Aggregate replay applies only sparse model operations', () =>
    Effect.gen(function* () {
      const { db, readDb } = yield* openTestDb(models);
      const allocate = vi.fn(() => Effect.succeed('unexpected'));
      const deliver = vi.fn(() => Effect.succeed({ reference: 'unexpected' }));
      const external = defineAggregateExternalContract({
        name: 'aggregateReceipt',
        version: 1,
        payload: requestReceiptV1.payload,
        response: sendExternalReceiptDefinitionV1.response,
      });
      const child = makeCommandOperation({
        destination: { service: receiptsService, version: 1 },
        contract: requestReceiptV1,
      });
      let evaluations = 0;
      const mixedReceipt = makeContract({
        definition: defineAggregateContract('mixedReceipt'),
        version: 1,
        payload: requestReceiptV1.payload,
        result: Schema.String,
        operations: {
          create,
          child,
          send: external.externalOperation,
          update: receiptV1.operations.update,
        },
        program: Effect.fn('mixedReceipt.program')(function* ({
          payload,
          operations,
        }) {
          evaluations++;
          const resourceId = payload.receiptId;
          yield* operations.create({
            resourceId,
            attributes: { ...pending, recipient: payload.recipient },
          });
          yield* operations.child({ payload });
          yield* operations.send({ payload });
          yield* operations.update({
            resourceId,
            attributes: { recipient: 'changed@example.com' },
          });
          return resourceId;
        }),
      });
      const aggregate = {
        aggregateName: 'receipt',
        aggregateVersion: 1,
      } as const;
      const definition = makeAggregateSessionDefinition<ISystem>()({
        identity: makeIdentity({ userId: primitives.text() }),
        ...session,
        ...aggregate,
        contracts: { mixedReceipt },
      });
      expect(makeAggregateSessionLock(definition)).toEqual({
        ...lock,
        ...aggregate,
        identity: encodeShape(definition.identity),
        identityBindings: {},
        origin: { kind: 'actor', ...actor },
        contracts: {
          mixedReceipt: { commandName: 'mixedReceipt', version: 1 },
        },
      });
      const aggregateId = 'receipt_one';
      const claims = {
        aggregateId,
        identity: { userId: 'member' },
        projection: {},
        identityBindings: {},
      };
      const command = {
        ...actor,
        ...aggregate,
        aggregateId,
        claims,
        kind: 'actor',
        sessionName: 'receipt',
        sessionId: 'sesn_receipt',
        commandName: 'mixedReceipt',
        contractVersion: 1,
        payload: yield* encodePayload(mixedReceipt, { version: 1, payload }),
      } as const;
      const inverses = yield* makeTx('replayReceipt')(function* (tx) {
        return yield* replayAggregateCommandTx({
          tx,
          definition,
          command,
          aggregateId,
          claims,
          stagedAt: recordedAt,
        });
      })(db).pipe(
        Effect.provideService(CuidFactory, allocate),
        Effect.provideService(ReceiptDelivery, deliver),
      );
      expect(evaluations).toBe(1);
      expect(allocate).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
      expect(inverses?.map(op => op.operationName)).toEqual([
        'create',
        'update',
      ]);
      expect(inverses?.some(op => 'operationIndex' in op)).toBe(false);
      expect(yield* readDb.findMany(receiptV1)).toMatchObject([
        { id: payload.receiptId, recipient: 'changed@example.com' },
      ]);
      yield* makeTx('undoReceiptReplay')(function* (tx) {
        for (const operation of [...(inverses ?? [])].reverse()) {
          yield* applyInverseOperationTx({ tx, model: receiptV1, operation });
        }
      })(db);
      expect(yield* readDb.findMany(receiptV1)).toEqual([]);
    }),
  );

  const definition = makeServiceSessionDefinition({
    identity: makeIdentity({ userId: primitives.text() }),
    ...session,
    ...address,
    contracts: { requestReceipt: requestReceiptV1 },
  });
  it.effect(
    'replays the staged Service command after undo without dispatch',
    () =>
      Effect.gen(function* () {
        const { db, readDb } = yield* openTestDb(models);
        const allocate = vi.fn(() => Effect.succeed('unexpected'));
        const deliver = vi.fn(() =>
          Effect.succeed({ reference: 'unexpected' }),
        );
        expect(makeServiceSessionLock(definition)).toEqual({
          ...lock,
          ...address,
          identity: encodeShape(definition.identity),
          identityBindings: {},
          ...actor,
          contracts: {
            requestReceipt: { commandName: 'requestReceipt', version: 1 },
          },
        });
        const stage = yield* makeTx('stageReceipt')(function* (tx) {
          return yield* evaluateServiceSessionCommandTx({
            tx,
            definition,
            contract: requestReceiptV1,
            payload,
            claims: { identity: { userId: 'member' }, identityBindings: {} },
          });
        })(db).pipe(
          Effect.provideService(CuidFactory, allocate),
          Effect.provideService(ReceiptDelivery, deliver),
        );
        expect(stage.command).not.toHaveProperty('id');
        expect(stage.inverseOperations).toEqual([
          {
            modelName: 'receipt',
            modelVersion: 1,
            resourceId: payload.receiptId,
            operationName: 'create',
          },
        ]);
        const before = yield* readDb.findMany(receiptV1);
        expect(before).toMatchObject([{ id: payload.receiptId, ...pending }]);
        yield* makeTx('undoStagedReceipt')(function* (tx) {
          yield* applyInverseOperationTx({
            tx,
            model: receiptV1,
            operation: stage.inverseOperations[0]!,
          });
        })(db);
        expect(yield* readDb.findMany(receiptV1)).toEqual([]);
        const replayed = yield* makeTx('replayServiceReceipt')(function* (tx) {
          return yield* replayServiceCommandTx({
            tx,
            definition,
            command: stage.command,
            claims: { identity: { userId: 'member' }, identityBindings: {} },
            stagedAt: new Date(stage.command.stagingOutcome.completedAt),
          });
        })(db).pipe(
          Effect.provideService(CuidFactory, allocate),
          Effect.provideService(ReceiptDelivery, deliver),
        );
        expect(replayed).toEqual(stage.inverseOperations);
        expect(yield* readDb.findMany(receiptV1)).toEqual(before);
        expect(allocate).not.toHaveBeenCalled();
        expect(deliver).not.toHaveBeenCalled();
      }),
  );

  const invalid = makeContract({
    definition: defineServiceContract('invalidReceipt'),
    version: 1,
    payload: {},
    operations: { create, send },
    program: Effect.fn('invalidReceipt.program')(function* ({ operations }) {
      yield* operations.create({
        resourceId: payload.receiptId,
        attributes: pending,
      });
      yield* operations.send({
        payload: JSON.parse('{"receiptId":"rcp_one","recipient":7}'),
      });
    }),
  });
  const suspended = makeContract({
    definition: defineServiceContract('suspendedReceipt'),
    version: 1,
    payload: {},
    program: () => Effect.promise(() => Promise.resolve()),
  });
  it.effect.each([
    { contract: invalid, code: 'contract-program-failed' },
    { contract: suspended, code: 'program-must-be-synchronous' },
  ])(
    'refuses $contract.commandName before local writes',
    ({ contract, code }) =>
      Effect.gen(function* () {
        const { db, readDb } = yield* openTestDb(models);
        const rejected = yield* makeTx('stageRejectedReceipt')(function* (tx) {
          return yield* evaluateServiceSessionCommandTx({
            tx,
            definition,
            contract,
            payload: {},
            claims: { identity: { userId: 'member' }, identityBindings: {} },
          });
        })(db).pipe(Effect.exit);
        expect(Exit.findErrorOption(rejected)).toMatchObject({
          _tag: 'Some',
          value: { code },
        });
        expect(yield* readDb.findMany(receiptV1)).toEqual([]);
      }),
  );
});

describe('Exact command destination registration', () => {
  const owner = defineService({ name: 'receipts' });
  const child = makeContract({
    definition: defineServiceContract('child'),
    version: 1,
    payload: {},
  });
  const operation = makeCommandOperation({
    destination: { service: owner, version: 1 },
    contract: child,
  });
  const source = makeContract({
    definition: defineServiceContract('source'),
    version: 1,
    payload: {},
    operations: { child: operation },
  });
  const contracts = { child, source };
  const props = {
    version: 1,
    models: {},
    actors: {
      system: makeActor({
        definition: defineServiceActor({ name: 'system' }),
        version: 1,
        db: makeQueryDbVersion({ models: {} }),
        selections: {},
        contracts,
      }),
    },
  } as const;
  const other = makeContract({
    definition: defineServiceContract('child'),
    version: 1,
    payload: {},
  });
  const mismatch =
    'Command operation receipts@1.child@1 must reference its exact ordinary contract System grant in this System';

  it('coalesces identical grants on the same command owner', () => {
    const release = makeService({ definition: owner, ...props, contracts });
    const coalesced = assembleOwnerContracts({
      ...release,
      actors: { selected: { contracts, deprecated: { contracts: {} } } },
      declaredContracts: release.contracts,
    });
    expect(Object.keys(coalesced)).toEqual(['child', 'source']);
    expect(coalesced.child).toBe(child);
    expect(coalesced.source).toBe(source);
    const services = { receipts: { releases: { 1: release } } };
    expect(() => makeSystem({ ...receiptsSystem, services })).not.toThrow();
  });

  const lookalike = {
    ...props,
    actors: {
      system: makeActor({
        definition: defineServiceActor({ name: 'system' }),
        version: 1,
        db: makeQueryDbVersion({ models: {} }),
        selections: {},
        contracts: { source, child: other },
      }),
    },
  };
  const conflict = { ...props, contracts: { child: other } };
  it.each([
    [
      'lookalike owner',
      makeService({ definition: receiptsService, ...props }),
      mismatch,
    ],
    [
      'lookalike contract',
      makeService({ definition: owner, ...lookalike }),
      mismatch,
    ],
    [
      'missing version',
      makeService({ definition: owner, ...props, version: 2 }),
      mismatch,
    ],
    [
      'conflicting grant',
      makeService({ definition: owner, ...conflict }),
      'Conflicting canonical contract child',
    ],
  ] as const)('refuses a %s', (_issue, declaration, message) => {
    const releases = { [declaration.version]: declaration };
    const services = { receipts: { releases } };
    expect(() => makeSystem({ ...receiptsSystem, services })).toThrow(message);
  });
});

const failedRequest = {
  _tag: 'Failure',
  recordedAt,
  failure: {
    _tag: 'ExternalRequestFailure',
    code: 'external-request-failed',
    message: 'Mail provider unavailable',
  },
} as const;

describe('Ordinary continuation payloads', () => {
  const continuation = makeContract({
    definition: defineServiceContract('recordExternalResponse'),
    version: 1,
    payload: { observedAt: primitives.text(), count: primitives.integer() },
  });
  const source = makeExternalContract({
    definition: defineServiceExternalContract({
      name: 'loadExternalCount',
      version: 1,
      payload: { requestedAt: primitives.date() },
      response: Schema.NumberFromString,
    }),
    request: () => Effect.succeed(12),
    onSuccess: {
      contract: continuation,
      payload: ({ payload, response }) => ({
        observedAt: payload.requestedAt.toISOString(),
        count: response,
      }),
    },
    onFailure: {
      contract: continuation,
      payload: ({ payload }) => ({
        observedAt: payload.requestedAt.toISOString(),
        count: 0,
      }),
    },
  });
  const declarations = {
    external: { loadExternalCount: source },
    contracts: { recordExternalResponse: continuation },
  };
  const success = { _tag: 'Success', success: '12', recordedAt } as const;
  it.effect.each([
    { externalOutcome: success, count: 12 },
    { externalOutcome: failedRequest, count: 0 },
  ])(
    'rebuilds identical bytes from a frozen request and $externalOutcome._tag',
    ({ externalOutcome, count }) =>
      Effect.gen(function* () {
        const observedAt = '2026-11-01T12:00:00.000Z';
        const build = buildExternalContinuation(declarations, {
          externalContractName: 'loadExternalCount',
          externalContractVersion: 1,
          payload: { requestedAt: observedAt },
          externalOutcome,
        });
        for (const ordinary of [yield* build, yield* build]) {
          expect(ordinary).toEqual({
            commandName: 'recordExternalResponse',
            contractVersion: 1,
            failure: null,
            payload: JSON.stringify({ observedAt, count }),
          });
        }
      }),
  );
});

describe('Receipt continuations', () => {
  const response = { reference: 'mail_one' };
  const success = { _tag: 'Success', success: response, recordedAt } as const;
  const work = {
    externalContractName: 'sendExternalReceipt',
    externalContractVersion: 1,
    payload,
    externalOutcome: success,
  };
  const late = {
    ...payload,
    providerReference: null,
    failureMessage: 'Mail provider unavailable',
  };
  it.effect(
    'retains a saved failure message in the ordinary continuation',
    () =>
      Effect.gen(function* () {
        const saved = yield* buildExternalContinuation(release, {
          ...work,
          externalOutcome: failedRequest,
        });
        expect(saved).toEqual({
          commandName: 'recordReceiptDelivery',
          contractVersion: 1,
          failure: null,
          payload: JSON.stringify(late),
        });
      }),
  );

  const row = {
    ...pending,
    id: payload.receiptId,
    createdAt: recordedAt,
    updatedAt: recordedAt,
  };
  it.effect.each([
    { reason: 'another receipt', seed: { ...row, id: 'rcp_missing' as const } },
    {
      reason: 'another recipient',
      seed: { ...row, recipient: 'other@example.com' },
    },
    {
      reason: 'completed delivery',
      seed: {
        ...row,
        deliveryState: 'sent' as const,
        providerReference: 'sent',
      },
    },
  ])('preserves $reason on a late failure', ({ seed }) =>
    Effect.gen(function* () {
      const { db, readDb } = yield* openTestDb(models);
      db.insert(receiptV1.drizzleSchema)
        .values(yield* receiptV1.table.encodeRow(seed))
        .run();
      const command = {
        ...systemCall,
        id: 'cmd_late',
        commandName: 'recordReceiptDelivery',
        payload: late,
      } as const;
      const failure = yield* Effect.flip(
        recordReceiptDelivery.evaluate({ command, db: readDb }),
      );
      expect(failure).toMatchObject({
        code: 'receipt-not-pending',
        scope: 'contract',
      });
      expect(yield* readDb.findMany(receiptV1)).toEqual([seed]);
    }),
  );

  const unavailable = 'external-operation-definition-unavailable';
  const invalidResponse = { ...success, success: { reference: 42 } };
  it.effect.each([
    {
      field: 'name',
      changed: { externalContractName: 'other' },
      code: unavailable,
    },
    {
      field: 'version',
      changed: { externalContractVersion: 2 },
      code: unavailable,
    },
    {
      field: 'payload',
      changed: { payload: { ...payload, forged: true } },
      code: 'external-payload-invalid',
    },
    {
      field: 'response',
      changed: { externalOutcome: invalidResponse },
      code: 'external-continuation-response-invalid',
    },
  ])('refuses a malformed retained $field', ({ changed, code }) =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        buildExternalContinuation(release, { ...work, ...changed }),
      );
      expect(failure.code).toBe(code);
    }),
  );

  it.effect('requires the exact registered continuation', () =>
    Effect.gen(function* () {
      const lookalike = makeContract({
        definition: defineServiceContract('recordReceiptDelivery'),
        version: 1,
        payload: recordReceiptDelivery.payload,
      });
      const failure = yield* Effect.flip(
        buildExternalContinuation(
          {
            external: release.external,
            contracts: { recordReceiptDelivery: lookalike },
          },
          work,
        ),
      );
      expect(failure.code).toBe('external-continuation-unregistered');
    }),
  );
  const externalOrigin = {
    parentCommandId: 'cmd_request',
    operationIndex: 1,
  } as const;
  const wrongParent = {
    ...externalOrigin,
    parentCommandId: 'cmd_other',
  } as const;
  const wrongIndex = { ...externalOrigin, operationIndex: 3 };
  it.effect.each([
    { field: 'parent', changed: { externalOrigin: wrongParent } },
    { field: 'operation', changed: { externalOrigin: wrongIndex } },
    { field: 'name', changed: { commandName: 'requestReceipt' } },
    { field: 'version', changed: { contractVersion: 2 } },
  ])(
    'reserves the failed continuation ID against a different $field',
    ({ changed }) =>
      Effect.gen(function* () {
        const unmappable = {
          contract: recordReceiptDelivery,
          payload: () => {
            throw new Error('mapper-refused');
          },
        };
        const request = makeExternalContract({
          definition: sendExternalReceiptDefinitionV1,
          request: () => Effect.succeed({ reference: 'delivered' }),
          onSuccess: unmappable,
          onFailure: unmappable,
        });
        const owner = makeService({
          definition: receiptsService,
          version: 1,
          models,
          actors: { system: release.actors.system },
          contracts: { recordReceiptDelivery },
          external: { sendExternalReceipt: request },
        });
        const system = makeSystem({
          ...receiptsSystem,
          services: { receipts: { releases: { 1: owner } } },
        });
        const stores = yield* makeHarnessStores(system);
        const store = yield* stores.forService(address);
        const countExecution = vi.fn((_name: string) => Effect.void);
        const provideReleaseLayer = makeOwnerReleaseLayerProvider(
          yield* Effect.scope,
        );
        const queue: IQueuedHarnessWork[] = [];
        const executor = makeHarnessExecutor({
          system,
          readAggregateApi: () => Effect.die('Unexpected Aggregate read'),
          stores,
          agents: yield* makeHarnessAgents(system),
          queue,
          countExecution,
          provideReleaseLayer,
        });
        const read = () =>
          store.db.select().from(receiptV1.drizzleSchema).all();

        yield* executor.execute({
          ...systemCall,
          id: 'cmd_request',
          commandName: 'requestReceipt',
          payload,
        });
        const before = read();
        expect(before).toMatchObject([{ id: payload.receiptId, ...pending }]);
        const work = queue.shift();
        if (work?.kind !== 'external') {
          expect.fail('Expected delivery after creation');
        }
        expect(work.externalOrigin).toEqual(externalOrigin);
        expect(work.contract).toBe(request);
        expect(work.payload).toEqual(payload);
        const result = yield* runHarnessExternal({
          readServiceApi: () => Effect.die('Unexpected read'),
          executor,
          countExecution,
          provideReleaseLayer,
          work,
        });
        const { id } = result.command;
        expect(result.command).toMatchObject({
          id: expect.stringMatching(/^cmd_receipts_/),
          externalOrigin,
          ...address,
          commandName: 'recordReceiptDelivery',
          contractVersion: 1,
          payload: null,
        });
        expect(result.outcome.finalizedAt).toBeInstanceOf(Date);
        if (result.outcome.result._tag !== 'Failure') {
          expect.fail('Expected a mapper refusal');
        }
        const { failure } = result.outcome.result;
        expect(failure.code).toBe('external-continuation-payload-failed');
        const retained = {
          kind: 'continuation' as const,
          origin: 'external' as const,
          branch: 'onSuccess' as const,
          externalOrigin,
          id,
          commandName: 'recordReceiptDelivery',
          contractVersion: 1,
          payload: null,
          failure,
        };
        const conflict = yield* Effect.flip(
          executor.executeContinuation(store, { ...retained, ...changed }),
        );
        expect(conflict).toMatchObject({
          code: 'system-harness-command-identity-conflict',
        });
        const retry = yield* executor.executeContinuation(store, retained);
        expect(retry.command).toEqual(result.command);
        expect(retry.outcome).toEqual(result.outcome);
        expect(read()).toEqual(before);
        expect(queue).toEqual([]);
        expect(countExecution.mock.calls.flat()).toEqual([
          'requestReceipt',
          'sendExternalReceipt',
          'recordReceiptDelivery',
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provideContext(Context.makeUnsafe<unknown>(new Map())),
      ),
  );
});
