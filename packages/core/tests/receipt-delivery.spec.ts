import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { adaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/adaptPayload/adaptPayload';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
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
import { prepareHarnessOutput } from '@zerospin/core/testing/systemHarness/prepareHarnessOutput';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { CuidFactory, encodeShape, primitives } from '@zerospin/shapes';
import { Context, Effect, Exit, Layer, Schema } from 'effect';
import { TestClock } from 'effect/testing';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { messageV1 } from './fixtures/messageV1.ts';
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
  continuationCommandId: null,
} as const;
const recordedAt = new Date('2026-10-17T12:00:00Z');
const receiptsSystem = { name: 'receipts', aggregates: {} } as const;
const system = makeSystem({
  ...receiptsSystem,
  services: { receipts: { releases: { 1: release } } },
});
const systemCall = {
  ...address,
  origin: 'direct',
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
        yield* harness.flush();
        expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
        expect(yield* read).toMatchObject([
          { id: payload.receiptId, recipient: payload.recipient, ...expected },
        ]);
      }),
  );

  it.effect('keeps the private continuation off direct Service calls', () =>
    Effect.gen(function* () {
      const deliver = vi.fn(() => success);
      const harness = yield* makeSystemHarness({
        system,
        layer: api => {
          expect(api.getServiceApi(release)).not.toHaveProperty(
            'recordReceiptDelivery',
          );
          return Layer.succeed(ReceiptDelivery, deliver);
        },
      });
      expect(
        yield* harness.systemApi.executeServiceQuery(receiptQuery),
      ).toEqual([]);
      expect(deliver).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    'refuses a private continuation push before writing or dispatching',
    () =>
      Effect.gen(function* () {
        const { harness, deliver, read } = yield* openDelivery(success);
        const refusal = yield* Effect.flip(
          harness.push({
            ...address,
            id: 'cmd_direct',
            commandName: 'recordReceiptDelivery',
            contractVersion: 1,
            origin: 'continuation',
            sourceIndex: 1,
            operationIndex: 1,
            payload: {
              payload,
              outcome: {
                _tag: 'Success',
                success: { reference: 'forged' },
                recordedAt,
              },
            },
          }),
        );
        expect(refusal.code).toBe('system-harness-command-forbidden');
        yield* harness.flush();
        expect(yield* read).toEqual([]);
        expect(deliver).not.toHaveBeenCalled();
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
            origin: 'operation',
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
          contracts: release.contracts,
          external: { sendExternalReceipt: sendExternalReceiptV1 },
          extensions: { requestReceipt: copy },
        });
        const ping = makeContract({
          definition: defineServiceContract('ping'),
          version: 1,
          payload: {},
          operations: { create: messageV1.operations.create },
          program: ({ operations }) =>
            operations.create({
              resourceId: 'msg_ping',
              attributes: { author: 'monitor', body: 'online' },
            }),
        });
        const other = makeService({
          definition: defineService({ name: 'other' }),
          version: 1,
          models: { message: messageV1 },
          contracts: { ping },
          actors: {},
        });
        const system = makeSystem({
          ...receiptsSystem,
          services: {
            other: { releases: { 1: other } },
            copies: { releases: { 1: owner } },
          },
        });
        const queue: IQueuedHarnessWork[] = [];
        const indexByChain = new Map<string, number>();
        const executor = makeHarnessExecutor({
          system,
          stores: yield* makeHarnessStores({ system, queue, indexByChain }),
          indexByChain,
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
      input: {
        payload,
        outcome: {
          _tag: 'Success',
          success: { reference: 'forged' },
          recordedAt,
        },
      },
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
          message: `No direct grant for ${commandName}@1`,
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
    expect(release.external.sendExternalReceipt).toBe(sendExternalReceiptV1);
    const portable = spec.services.receipts!.releases[1]!;
    expect(portable.actors).toEqual({});
    expect(portable.external).toEqual({ sendExternalReceipt: 1 });
    expect(portable.trustedContracts).toEqual({ requestReceipt: 1 });
  });

  const ordinary =
    'Trusted contract grant requires an ordinary invocation contract';
  const exact = 'Trusted contract grant must match its exact release binding';
  const externalKind =
    'External grant contract has incompatible contract metadata';
  const required = 'External operation must match the owner external grant';
  it.each([
    [
      'external System grant',
      { trustedContracts: { sendExternalReceipt: 1 } },
      ordinary,
    ],
    [
      'direct continuation',
      { trustedContracts: { recordReceiptDelivery: 1 } },
      ordinary,
    ],
    ['wrong version', { trustedContracts: { requestReceipt: 2 } }, exact],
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
      Object.assign(invalid.services.receipts!.releases[1]!, changed);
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
        operations: { create: receiptV1.operations.create },
        program: ({ operations }) =>
          operations
            .create({ resourceId: payload.receiptId, attributes: pending })
            .pipe(Effect.as(result)),
      });
      const release = makeService({
        definition: receiptsService,
        version: 1,
        models,
        contracts: { readNative: contract },
        actors: {},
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
    const adapt = vi.fn((name: string) => ({ name, suffix: 'new' }));
    const guard = vi.fn(() => Effect.void);
    const upgraded = upgradeContract({
      from: original,
      version: 2,
      payload: { suffix: primitives.text() },
      up: ({ payload }) => adapt(payload.name),
      down: (): typeof AdapterRefused => AdapterRefused,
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

  it.effect.each([
    { fromVersion: 1, toVersion: 2, identity: { userId: 'reader' } },
    { fromVersion: 2, toVersion: 1, identity: undefined },
  ] as const)(
    'preserves explicit payload adapter refusal from $fromVersion to $toVersion',
    ({ fromVersion, toVersion, identity }) =>
      Effect.gen(function* () {
        const original = makeContract({
          definition: defineServiceContract('versionedCommand'),
          version: 1,
          payload: { name: primitives.text() },
        });
        const up = vi.fn((): typeof AdapterRefused => AdapterRefused);
        const down = vi.fn((): typeof AdapterRefused => AdapterRefused);
        const upgraded = upgradeContract({
          from: original,
          version: 2,
          up,
          down,
        });
        const payload = { name: 'original' };
        const refusal = yield* adaptPayload(upgraded, {
          fromVersion,
          toVersion,
          payload,
          identity,
        }).pipe(Effect.flip);
        expect(refusal).toBe(AdapterRefused);
        const adapter = fromVersion === 1 ? up : down;
        expect(adapter).toHaveBeenCalledExactlyOnceWith(
          identity === undefined ? { payload } : { payload, identity },
        );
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

  const claims = { identity: { userId: 'member' }, identityBindings: {} };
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
            claims,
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
            claims,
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
    operations: { create: receiptV1.operations.create },
    program: ({ operations }) =>
      Effect.gen(function* () {
        const recipient = yield* Effect.promise(() =>
          Promise.resolve(payload.recipient),
        );
        yield* operations.create({
          resourceId: payload.receiptId,
          attributes: { ...pending, recipient },
        });
      }),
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
            claims,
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
  const childOps = { create: receiptV1.operations.create };
  const child = makeContract({
    definition: defineServiceContract('child'),
    version: 1,
    payload: {},
    operations: childOps,
    program: ({ operations }) =>
      operations.create({ resourceId: payload.receiptId, attributes: pending }),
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
    program: ({ operations }) => operations.child({ payload: {} }),
  });
  const contracts = { child, source };
  const props = {
    version: 1,
    models,
    contracts,
    actors: {},
  } as const;
  const other = makeContract({
    definition: defineServiceContract('child'),
    version: 1,
    payload: {},
    operations: childOps,
    program: ({ operations }) =>
      operations.create({ resourceId: payload.receiptId, attributes: pending }),
  });
  const mismatch =
    'Command operation receipts@1.child@1 must reference its exact trusted release contract in this System';

  const db = makeQueryDbVersion({ models });
  const operator = {
    definition: defineServiceActor({ name: 'operator' }),
    version: 1,
    db,
    selections: { receipt: db.findMany(receiptV1) },
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.String,
      authenticate: () => Effect.die('unused'),
    },
  };

  it('coalesces identical grants on the same command owner', () => {
    const release = makeService({
      definition: owner,
      ...props,
      actors: { operator: makeActor({ ...operator, contracts: { child } }) },
    });
    expect(release.contracts.child).toBe(
      release.actors.operator.contracts.child,
    );
    const services = { receipts: { releases: { 1: release } } };
    expect(() => makeSystem({ ...receiptsSystem, services })).not.toThrow();
  });

  const lookalike = {
    ...props,
    contracts: { source, child: other },
    actors: {},
  };
  const conflict = {
    ...props,
    actors: {
      operator: makeActor({ ...operator, contracts: { child: other } }),
    },
  };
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

describe('Frozen external inputs', () => {
  const observed = vi.fn(
    (_requestedAt: number, _result: string) => Effect.void,
  );
  const definition = defineServiceExternalContract({
    name: 'loadExternalCount',
    version: 1,
    payload: { requestedAt: primitives.date() },
    response: Schema.NumberFromString,
  });
  const continuation = makeContinuation({
    definition: defineServiceContract('recordExternalResponse'),
    version: 1,
    continues: definition,
    models: {},
    operations: {},
    program: props => {
      const { payload, outcome } = props;
      return observed(
        payload.requestedAt.getTime(),
        outcome._tag === 'Success'
          ? outcome.success.toFixed()
          : outcome.failure.code,
      );
    },
  });
  const source = makeExternalContract({
    definition,
    request: () => Effect.succeed(12),
    continuation,
  });
  const declarations = makeService({
    definition: defineService({ name: 'counts' }),
    version: 1,
    models: {},
    external: { loadExternalCount: source },
  });
  const success = { _tag: 'Success', success: '12', recordedAt } as const;
  it.effect.each([
    {
      externalOutcome: success,
      expected: { ...success, success: 12 },
      result: '12',
    },
    {
      externalOutcome: failedRequest,
      expected: failedRequest,
      result: 'external-request-failed',
    },
  ])(
    'preserves the request timestamp and $externalOutcome._tag across replay',
    ({ externalOutcome, expected, result }) =>
      Effect.gen(function* () {
        observed.mockClear();
        const requestedAt = '2026-11-01T12:00:00.000Z';
        const build = buildExternalContinuation(declarations, {
          externalContractName: 'loadExternalCount',
          externalContractVersion: 1,
          payload: { requestedAt },
          externalOutcome,
        });
        const command = yield* build;
        if (command === null) expect.fail('Expected a frozen continuation');
        expect(yield* build).toEqual(command);
        const input = yield* decodeAndAdaptPayload(continuation, { command });
        expect(input).toEqual({
          payload: { requestedAt: new Date(requestedAt) },
          outcome: expected,
        });
        const { readDb } = yield* openTestDb({});
        yield* continuation.evaluate({
          command: {
            serviceName: 'counts',
            serviceVersion: 1,
            id: 'cmd_count',
            ...command,
            origin: 'continuation',
            sourceIndex: 1,
            operationIndex: 0,
            payload: input,
          },
          db: readDb,
        });
        expect(observed).toHaveBeenCalledExactlyOnceWith(
          Date.parse(requestedAt),
          result,
        );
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
  const late = { payload, outcome: failedRequest };
  it.effect(
    'freezes the request and its recorded failure without projecting fields',
    () =>
      Effect.gen(function* () {
        const saved = yield* buildExternalContinuation(release, {
          ...work,
          externalOutcome: failedRequest,
        });
        if (!saved) expect.fail('Missing private continuation');
        expect(saved).toMatchObject({
          commandName: 'recordReceiptDelivery',
          contractVersion: 1,
        });
        expect(
          Schema.decodeUnknownSync(recordReceiptDelivery.continuationCodec)(
            saved.payload,
          ),
        ).toEqual(late);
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
        ...address,
        origin: 'continuation',
        sourceIndex: 1,
        operationIndex: 1,
        id: 'cmd_late',
        commandName: 'recordReceiptDelivery',
        contractVersion: 1,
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
      code: 'validate-command-payload-failed',
    },
    {
      field: 'response',
      changed: { externalOutcome: invalidResponse },
      code: 'validate-command-payload-failed',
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
      const external = {
        ...sendExternalReceiptV1.external,
        definition: { ...sendExternalReceiptDefinitionV1 },
      };
      const failure = yield* Effect.flip(
        buildExternalContinuation(
          {
            ...release,
            external: {
              sendExternalReceipt: { ...sendExternalReceiptV1, external },
            },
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
  const send = makeCommandOperation({
    destination: { service: receiptsService, version: 1 },
    contract: requestReceiptV1,
  });
  it.effect.each([
    { name: 'command', operation: send },
    {
      name: 'external request',
      operation: sendExternalReceiptDefinitionV1.externalOperation,
    },
  ])('rejects a $name emitted by a continuation', ({ operation }) =>
    Effect.gen(function* () {
      const queue: IQueuedHarnessWork[] = [];
      const stores = yield* makeHarnessStores({
        system,
        queue,
        indexByChain: new Map(),
      });
      const store = yield* stores.forService(address);
      const failure = yield* Effect.flip(
        prepareHarnessOutput({
          store,
          command: {
            ...address,
            id: 'cmd_private',
            origin: 'continuation',
            sourceIndex: 1,
            operationIndex: 1,
            commandName: 'recordReceiptDelivery',
            contractVersion: 1,
            payload: { payload, outcome: success },
          },
          operations: [yield* operation.make({ payload })],
        }),
      );
      expect(failure.code).toBe('continuation-outgoing-operation-forbidden');
      expect(queue).toEqual([]);
    }),
  );

  const sourcePosition = { sourceIndex: 1, operationIndex: 1 };
  const wrongSource = { ...sourcePosition, sourceIndex: 3 };
  const wrongOperation = { ...sourcePosition, operationIndex: 3 };
  const openExecutor = Effect.fn('receiptDelivery.openExecutor')(function* () {
    const queue: IQueuedHarnessWork[] = [];
    const indexByChain = new Map<string, number>();
    const stores = yield* makeHarnessStores({ system, queue, indexByChain });
    const store = yield* stores.forService(address);
    const provideReleaseLayer = makeOwnerReleaseLayerProvider(
      yield* Effect.scope,
    );
    const deliver = vi.fn(() => Effect.succeed(response));
    const countExecution = vi.fn(
      (_name: string): Effect.Effect<void, IAnyError> => Effect.void,
    );
    const executor = makeHarnessExecutor({
      system,
      stores,
      readAggregateApi: () => Effect.die('Unexpected Aggregate read'),
      queue,
      indexByChain,
      countExecution,
      provideReleaseLayer,
    });
    return {
      executor,
      store,
      queue,
      countExecution,
      deliver,
    };
  });

  it.effect.each([
    { field: 'parent position', position: wrongSource },
    { field: 'operation position', position: wrongOperation },
    { field: 'unsettled request', position: sourcePosition },
  ])(
    'rejects a fresh private ID for a forged $field before execution',
    ({ position }) =>
      Effect.gen(function* () {
        const { executor, store, queue, countExecution, deliver } =
          yield* openExecutor();
        yield* executor.execute({
          ...systemCall,
          id: 'cmd_request',
          commandName: 'requestReceipt',
          payload,
        });
        const before = store.db.select().from(receiptV1.drizzleSchema).all();
        const continuation = {
          origin: 'continuation',
          id: 'cmd_forged',
          ...position,
          commandName: 'recordReceiptDelivery',
          contractVersion: 1,
          payload: JSON.stringify({ payload, outcome: success }),
        } as const;
        // Even a test with access to the queue cannot manufacture a settlement.
        const work = queue[0];
        if (work?.kind !== 'external') {
          expect.fail('Expected an external request');
        }
        expect(Reflect.set(work, 'continuation', continuation)).toBe(false);
        expect(
          Reflect.set(work.externalOrigin, 'parentCommandId', 'cmd_other'),
        ).toBe(false);
        expect(Reflect.set(work.externalOrigin, 'operationIndex', 3)).toBe(
          false,
        );
        const refusal = yield* Effect.exit(
          executor.executeContinuation({ store, continuation }),
        );
        expect(Exit.findErrorOption(refusal)).toMatchObject({
          value: { code: 'system-harness-command-forbidden' },
        });
        const direct = yield* Effect.exit(
          executor.execute({
            ...address,
            ...continuation,
            payload: { payload, outcome: success },
          }),
        );
        expect(Exit.findErrorOption(direct)).toMatchObject({
          value: { code: 'system-harness-command-forbidden' },
        });
        expect(store.db.select().from(receiptV1.drizzleSchema).all()).toEqual(
          before,
        );
        expect(countExecution.mock.calls.flat()).toEqual(['requestReceipt']);
        expect(deliver).not.toHaveBeenCalled();
        expect(queue).toHaveLength(1);
        yield* executor.execute({
          ...systemCall,
          id: 'cmd_next',
          commandName: 'requestReceipt',
          payload: { ...payload, receiptId: 'rcp_next' },
        });
        expect(
          queue.map(work => 'sourceIndex' in work && work.sourceIndex),
        ).toEqual([1, 2]);
      }).pipe(
        Effect.scoped,
        Effect.provideContext(Context.makeUnsafe<unknown>(new Map())),
      ),
  );

  // 1. Hold the settled request before the private write.
  // 2. Check each binding against the queued settlement.
  // 3. Retry with the original ID and frozen input.
  // 4. Check retained identity and repeat the same delivery.
  it.effect(
    'resumes a settled request once and preserves its operation identity',
    () =>
      Effect.gen(function* () {
        const { executor, store, queue, countExecution, deliver } =
          yield* openExecutor();
        // 1 — The provider returns once while the local command is held.
        countExecution.mockImplementation((name: string) =>
          name === 'recordReceiptDelivery'
            ? Effect.fail(makeZerospinError('system-harness-work-limit'))
            : Effect.void,
        );
        yield* executor.execute({
          ...systemCall,
          id: 'cmd_request',
          commandName: 'requestReceipt',
          payload,
        });
        const work = queue[0];
        if (work?.kind !== 'external') {
          expect.fail('Expected delivery after creation');
        }
        expect(work.externalOrigin).toEqual(externalOrigin);
        expect(work.contract).toBe(sendExternalReceiptV1);
        expect(work.payload).toEqual(payload);
        const run = executor
          .executeExternal({
            work,
            readServiceApi: () => Effect.die('Unexpected read'),
          })
          .pipe(Effect.provideService(ReceiptDelivery, deliver));
        const stopped = yield* Effect.exit(run);
        expect(Exit.findErrorOption(stopped)).toMatchObject({
          value: { code: 'system-harness-work-limit' },
        });
        const before = store.db.select().from(receiptV1.drizzleSchema).all();
        expect(before).toMatchObject([{ id: payload.receiptId, ...pending }]);
        const held = executor.pendingContinuation(work);
        if (held === undefined) expect.fail('Expected a queued continuation');
        expect(held).toMatchObject({
          id: expect.stringMatching(/^cmd_receipts_/),
          ...sourcePosition,
          commandName: 'recordReceiptDelivery',
          contractVersion: 1,
        });

        expect(held).not.toHaveProperty('parentCommandId');
        // 2 — A private name and a valid payload alone confer no authority.
        countExecution.mockImplementation(() => Effect.void);
        const changes = [
          {
            field: 'outcome',
            changed: {
              payload: JSON.stringify({ payload, outcome: failedRequest }),
            },
          },
          { field: 'parent position', changed: wrongSource },
          { field: 'operation position', changed: wrongOperation },
          { field: 'contract', changed: { commandName: 'requestReceipt' } },
          { field: 'version', changed: { contractVersion: 2 } },
          { field: 'payload', changed: { payload: held.payload + ' ' } },
        ];
        const wrongStore = yield* Effect.exit(
          executor.executeContinuation({
            store: { ...store },
            continuation: held,
          }),
        );
        expect(Exit.findErrorOption(wrongStore)).toMatchObject({
          value: { code: 'system-harness-command-forbidden' },
        });
        // A changing field must never pass validation under a different ID.
        const readId = vi.fn(() => held.id).mockReturnValueOnce('cmd_other');
        const changing = yield* Effect.exit(
          executor.executeContinuation({
            store,
            continuation: {
              ...held,
              get id() {
                return readId();
              },
            },
          }),
        );
        expect(Exit.findErrorOption(changing)).toMatchObject({
          value: { code: 'system-harness-command-forbidden' },
        });
        expect(readId).toHaveBeenCalledTimes(1);
        for (const { field, changed } of [
          ...changes,
          { field: 'id', changed: { id: 'cmd_other' as const } },
        ]) {
          const refusal = yield* Effect.exit(
            executor.executeContinuation({
              store,
              continuation: { ...held, ...changed },
            }),
          );
          expect(Exit.findErrorOption(refusal), field).toMatchObject({
            value: { code: 'system-harness-command-forbidden' },
          });
        }
        expect(store.db.select().from(receiptV1.drizzleSchema).all()).toEqual(
          before,
        );
        expect(queue).toHaveLength(1);
        expect(executor.pendingContinuation(work)).toEqual(held);
        expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
        expect(countExecution.mock.calls.flat()).toEqual([
          'requestReceipt',
          'sendExternalReceipt',
          'recordReceiptDelivery',
        ]);

        // 3 — The original provider time survives the delayed local write.
        yield* TestClock.adjust('1 second');
        const result = yield* run;
        if (!result) expect.fail('Expected the settled continuation');
        expect(result.outcome._tag).toBe('Success');
        expect(result.command).toEqual({ ...address, ...held });
        expect(JSON.parse(held.payload)).toEqual({
          payload,
          outcome: {
            _tag: 'Success',
            success: response,
            recordedAt: '1970-01-01T00:00:00.000Z',
          },
        });
        const after = store.db.select().from(receiptV1.drizzleSchema).all();
        expect(after).toMatchObject([
          {
            id: payload.receiptId,
            deliveryState: 'sent',
            providerReference: response.reference,
            continuationCommandId: held.id,
          },
        ]);

        // 4 — A changed binding conflicts with the committed command.
        for (const { field, changed } of changes) {
          const conflict = yield* Effect.exit(
            executor.executeContinuation({
              store,
              continuation: { ...held, ...changed },
            }),
          );
          expect(Exit.findErrorOption(conflict), field).toMatchObject({
            value: { code: 'system-harness-command-identity-conflict' },
          });
        }
        yield* TestClock.adjust('1 second');
        expect(yield* run).toEqual(result);
        expect(store.db.select().from(receiptV1.drizzleSchema).all()).toEqual(
          after,
        );
        expect(deliver).toHaveBeenCalledExactlyOnceWith(payload);
        expect(queue).toHaveLength(1);
        expect(executor.pendingContinuation(work)).toEqual(held);
        expect(countExecution.mock.calls.flat()).toEqual([
          'requestReceipt',
          'sendExternalReceipt',
          'recordReceiptDelivery',
          'recordReceiptDelivery',
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provideContext(Context.makeUnsafe<unknown>(new Map())),
      ),
  );
});
