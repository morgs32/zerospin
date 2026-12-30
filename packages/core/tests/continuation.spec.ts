import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { buildCommandContinuation } from '@zerospin/core/contracts/buildCommandContinuation';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import {
  encodeCommandRefusal,
  encodeFailure,
  resolveFailure,
} from '@zerospin/core/contracts/failureCodec';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { scopeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prepareCommandOperation } from '@zerospin/core/contracts/prepareCommandOperation';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import {
  ContractError,
  isZerospinError,
  makeZerospinError,
  matchZerospinErrorCode,
} from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { receiptsServiceReleaseV1 } from './fixtures/receipts/receiptsServiceReleaseV1.ts';
import {
  receiptsService,
  receiptV1,
  sendExternalReceiptDefinitionV1,
} from './fixtures/receipts/receiptV1.ts';

describe('Private continuations', () => {
  const destination = {
    service: defineService({ name: 'orders' }),
    version: 1,
  };
  const purchase = makeModel({
    definition: defineModel({ name: 'purchase', abbreviation: 'pur' }),
    version: 1,
    attributes: { item: primitives.text() },
    indexes: [],
  });
  const order = makeContract({
    definition: defineServiceContract('order'),
    version: 1,
    payload: { item: primitives.text() },
    result: Schema.NumberFromString,
    operations: { create: purchase.operations.create },
    program: ({ payload, operations }) =>
      operations
        .create({ resourceId: 'pur_one', attributes: payload })
        .pipe(Effect.as(1)),
  });
  const finish = makeContinuation({
    definition: defineServiceContract('finish'),
    version: 1,
    continues: order,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
  const send = makeCommandOperation({
    destination,
    contract: order,
    continuation: finish,
  });
  it.effect(
    'binds one private continuation to the exact operation and freezes its input',
    () =>
      Effect.gen(function* () {
        const operation = yield* send.make({ payload: { item: 'book' } });
        expect(operation.continuation).toBe(finish);
        const { continuation, ...incomplete } = Schema.encodeSync(send.schema)(
          operation,
        );
        expect(() =>
          Schema.decodeUnknownSync(send.schema)(incomplete),
        ).toThrow();
        expect(() =>
          Schema.decodeUnknownSync(send.schema)({
            ...incomplete,
            continuation: { ...continuation, version: 2 },
          }),
        ).toThrow();
        expect(Schema.encodeSync(send.schema)(operation)).toMatchObject({
          continuation: { commandName: 'finish', version: 1 },
        });
        expect(() =>
          Reflect.apply(makeCommandOperation, undefined, [
            {
              destination,
              contract: makeContract({
                definition: defineServiceContract('order'),
                version: 1,
                payload: { item: primitives.text() },
              }),
              continuation: finish,
            },
          ]),
        ).toThrow(/exact/);
      }),
  );

  const checkout = makeContract({
    definition: defineServiceContract('checkout'),
    version: 1,
    payload: {},
    operations: { send },
    program: ({ operations }) => operations.send({ payload: { item: 'book' } }),
  });
  const shop = {
    definition: defineService({ name: 'shop' }),
    version: 1,
    models: {},
    contracts: { checkout },
  };

  it('rejects a second operation binding across a contract and extension', () => {
    const extension = makeServiceContractExtension(checkout, {
      models: {},
      operations: { again: send },
      program: ({ operations }) =>
        operations.again({ payload: { item: 'book' } }),
    });
    expect(() =>
      makeService({ ...shop, extensions: { checkout: extension } }),
    ).toThrow(/duplicate continuation binding/);
  });

  it('rejects a model-only extension on a private continuation', () => {
    expect(() =>
      Reflect.apply(makeServiceContractExtension, undefined, [
        finish,
        { models: {}, operations: {}, program: () => Effect.void },
      ]),
    ).toThrow(/ordinary Service contract/);
  });

  it('rejects a second invocation grant for a private continuation', () => {
    expect(() =>
      Reflect.apply(makeService, undefined, [
        { ...shop, contracts: { checkout, finish } },
      ]),
    ).toThrow(/explicit invocation grant/);
  });

  it('rejects duplicate portable bindings under different operation keys', () => {
    const spec = makeReleaseSpec(makeService(shop));
    const operations = spec.contracts.checkout![1]!.commandOperations;
    Reflect.set(operations, 'again', operations.send);
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
      /duplicate continuation binding/,
    );
  });

  it.each([
    {
      reason: 'misidentified parent',
      failure: 'Release must select its exact contract declaration',
      change: (spec: typeof ReleaseSpecSchema.Type) =>
        Reflect.set(spec.contracts.checkout![1]!, 'version', 2),
    },
    {
      reason: 'missing parent',
      failure: 'Release must select its exact contract declaration',
      change: (spec: typeof ReleaseSpecSchema.Type) =>
        Reflect.deleteProperty(spec.contracts, 'checkout'),
    },
    {
      reason: 'mismatched input',
      failure:
        'Operation continuation must match its exact source and release inventory',
      change: (spec: typeof ReleaseSpecSchema.Type) =>
        Reflect.set(
          spec.contracts.finish![1]!.continues!,
          'payloadJsonSchema',
          {},
        ),
    },
  ])(
    'rejects a $reason in the independent ReleaseSpec',
    ({ change, failure }) => {
      const spec = makeReleaseSpec(makeService(shop));
      change(spec);
      expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
        failure,
      );
    },
  );

  it.effect(
    'freezes the exact extension operation and replays it after withdrawal',
    () =>
      Effect.gen(function* () {
        const checkout = makeContract({
          definition: defineServiceContract('checkout'),
          version: 1,
          payload: {},
          operations: { create: purchase.operations.create },
          program: ({ operations }) =>
            operations.create({
              resourceId: 'pur_checkout',
              attributes: { item: 'book' },
            }),
        });
        const extension = makeServiceContractExtension(checkout, {
          models: {},
          operations: { send },
          program: ({ operations }) =>
            operations.send({ payload: { item: 'book' } }),
        });
        const release = makeService({
          definition: defineService({ name: 'shop' }),
          version: 1,
          models: { purchase },
          contracts: { checkout },
          extensions: { checkout: extension },
        });
        expect(release.contracts).not.toHaveProperty('finish');
        const operation = yield* send.make({ payload: { item: 'book' } });
        const recorded = yield* prepareCommandOperation({
          operation,
          sourceRelease: release,
          declaration: { commandName: 'checkout', extension: true },
        });
        expect(recorded.continuation?.declaration).toEqual({
          commandName: 'checkout',
          extension: true,
          operationKey: 'send',
        });
        const finalizedAt = new Date('2026-01-01T12:00:00.000Z');
        const saved = yield* buildCommandContinuation(release, {
          recorded,
          outcome: { _tag: 'Success', success: '7', finalizedAt },
        });
        expect(saved).toEqual({
          commandName: 'finish',
          contractVersion: 1,
          payload:
            '{"payload":{"item":"book"},"outcome":{"_tag":"Success","success":"7","finalizedAt":"2026-01-01T12:00:00.000Z"}}',
        });
        const next = upgradeService({
          branchFrom: release,
          version: 2,
          extensions: { checkout: null },
        });
        expect(next.contracts).not.toHaveProperty('finish');
        const rejectedOperation = yield* Effect.flip(
          prepareCommandOperation({
            operation,
            sourceRelease: next,
            declaration: { commandName: 'checkout', extension: true },
          }),
        );
        expect(rejectedOperation.code).toBe(
          'command-operation-destination-unregistered',
        );
        const replacement = makeContinuation({
          definition: defineServiceContract('finish'),
          version: 2,
          continues: order,
          models: {},
          operations: {},
          program: () => Effect.void,
        });
        const changed = makeCommandOperation({
          destination,
          contract: order,
          continuation: replacement,
        });
        const updated = makeServiceContractExtension(checkout, {
          models: {},
          operations: { changed },
          program: ({ operations }) =>
            operations.changed({ payload: { item: 'book' } }),
        });
        expect(() =>
          upgradeService({
            branchFrom: next,
            version: 3,
            extensions: { checkout: updated },
          }),
        ).toThrow(/conflicting implementation/);
        expect(
          yield* decodeAndAdaptPayload(finish, {
            command: saved!,
          }),
        ).toEqual({
          payload: { item: 'book' },
          outcome: { _tag: 'Success', success: 7, finalizedAt },
        });
        expect(
          makeReleaseSpec(next).contracts.finish?.[1]?.continues,
        ).toMatchObject({
          operationName: 'command',
          contractName: 'order',
          contractVersion: 1,
        });
        const refusal = yield* buildCommandContinuation(release, {
          recorded,
          outcome: { _tag: 'AdmissionRefused' },
        });
        expect(JSON.parse(refusal!.payload).outcome).toEqual({
          _tag: 'AdmissionRefused',
        });
        expect(
          (yield* Effect.flip(
            buildCommandContinuation(release, {
              recorded,
              outcome: { _tag: 'Success', success: 7, finalizedAt },
            }),
          )).code,
        ).toBe('validate-command-payload-failed');
        const forged = structuredClone(recorded);
        Reflect.set(forged.continuation!.declaration, 'operationKey', 'other');
        const rejected = yield* Effect.flip(
          buildCommandContinuation(release, {
            recorded: forged,
            outcome: { _tag: 'AdmissionRefused' },
          }),
        );
        expect(rejected.code).toBe('command-continuation-unregistered');
        expect(
          (yield* Effect.flip(
            buildCommandContinuation(next, {
              recorded,
              outcome: { _tag: 'AdmissionRefused' },
            }),
          )).code,
        ).toBe('command-continuation-owner-mismatch');
      }),
  );

  it.effect(
    'uses the external response codec and excludes admission refusals',
    () =>
      Effect.gen(function* () {
        const definition = defineServiceExternalContract({
          name: 'charge',
          version: 1,
          payload: { item: primitives.text() },
          response: Schema.NumberFromString,
        });
        const finish = makeContinuation({
          definition: defineServiceContract('finish'),
          version: 1,
          continues: definition,
          models: {},
          operations: {},
          program: () => Effect.void,
        });
        const charge = makeExternalContract({
          definition,
          request: () => Effect.succeed(1),
          continuation: finish,
        });
        const release = makeService({
          definition: defineService({ name: 'shop' }),
          version: 1,
          models: {},
          external: { charge },
        });
        expect(release.contracts).not.toHaveProperty('finish');
        const recordedAt = new Date('2026-01-01T12:00:00.000Z');
        const work = {
          externalContractName: 'charge',
          externalContractVersion: 1,
          payload: { item: 'book' },
          externalOutcome: { _tag: 'Success', success: '7', recordedAt },
        } as const;
        const saved = yield* buildExternalContinuation(release, work);
        expect(
          yield* decodeAndAdaptPayload(finish, { command: saved! }),
        ).toEqual({
          payload: { item: 'book' },
          outcome: { _tag: 'Success', success: 7, recordedAt },
        });
        expect(() =>
          Schema.decodeUnknownSync(finish.continuationCodec)(
            '{"payload":{"item":"book"},"outcome":{"_tag":"AdmissionRefused"}}',
          ),
        ).toThrow();
        const next = upgradeService({
          rebuildFrom: release,
          version: 2,
          external: { charge: null },
        });
        expect(next.contracts).not.toHaveProperty('finish');
        expect(makeReleaseSpec(next).contracts.finish).toEqual(
          makeReleaseSpec(release).contracts.finish,
        );
        const rejected = yield* Effect.flip(
          buildExternalContinuation(next, work),
        );
        expect(rejected.code).toBe('external-operation-definition-unavailable');
      }),
  );

  it.effect(
    'rolls back a refused continuation and applies the next delivery',
    () =>
      Effect.gen(function* () {
        const recordReceiptDelivery = makeContinuation({
          definition: defineServiceContract('recordReceiptDelivery'),
          version: 1,
          continues: sendExternalReceiptDefinitionV1,
          models: {},
          operations: { update: receiptV1.operations.update },
          failures: {
            staleReceipt: ContractError.schema({ code: 'receipt-not-pending' }),
          },
          program: Effect.fn(function* ({
            payload,
            outcome,
            operations,
            failures,
          }) {
            if (outcome._tag !== 'Success') return;
            yield* operations.update({
              resourceId: payload.receiptId,
              attributes: {
                deliveryState: 'sent',
                providerReference: outcome.success.reference,
              },
            });
            if (payload.receiptId === 'rcp_late') {
              return yield* failures.staleReceipt.make();
            }
          }),
        });
        const sendExternalReceipt = makeExternalContract({
          definition: sendExternalReceiptDefinitionV1,
          request: () => Effect.succeed({ reference: 'mail_one' }),
          continuation: recordReceiptDelivery,
        });
        const { models, actors, contracts } = receiptsServiceReleaseV1;
        const release = makeService({
          definition: receiptsService,
          version: 1,
          models,
          actors,
          contracts,
          external: { sendExternalReceipt },
        });
        const harness = yield* makeSystemHarness({
          system: makeSystem({
            name: 'receipts',
            aggregates: {},
            services: { receipts: { releases: { 1: release } } },
          }),
        });
        const address = { serviceName: 'receipts', serviceVersion: 1 };
        const read = harness.systemApi.executeServiceQuery({
          ...address,
          query: makeQueryDbVersion({ models }).findMany(receiptV1, {
            orderBy: { id: 'asc' },
          }),
        });
        for (const receiptId of ['rcp_late', 'rcp_next']) {
          yield* harness.push({
            ...address,
            kind: 'system',
            origin: 'system',
            commandName: 'requestReceipt',
            contractVersion: 1,
            id: `cmd_${receiptId}`,
            payload: { receiptId, recipient: 'reader@example.com' },
          });
          yield* harness.flush();
        }
        expect(yield* read).toMatchObject([
          { id: 'rcp_late', deliveryState: 'pending', providerReference: null },
          {
            id: 'rcp_next',
            deliveryState: 'sent',
            providerReference: 'mail_one',
          },
        ]);
      }),
  );

  it.effect(
    'recognizes declared failures and preserves framework failures without a business match',
    () =>
      Effect.gen(function* () {
        const order = makeContract({
          definition: defineServiceContract('order'),
          version: 1,
          payload: { placedAt: primitives.date() },
          failures: { soldOut: ContractError.schema({ code: 'sold-out' }) },
        });
        const finish = makeContinuation({
          definition: defineServiceContract('finish'),
          version: 1,
          continues: order,
          models: {},
          operations: {},
          failures: { stale: ContractError.schema({ code: 'stale-order' }) },
          program: () => Effect.void,
        });
        const placedAt = new Date('2026-01-01T10:00:00.000Z');
        const finalizedAt = new Date('2026-01-01T12:00:00.000Z');
        const failure = yield* encodeFailure(
          order,
          order.failures.soldOut.make(),
        );
        const framework = yield* encodeFailure(
          order,
          makeZerospinError('operation-row-not-found'),
        );
        const failures = [
          { wire: failure, expected: 'sold-out', recognized: true },
          {
            wire: framework,
            expected: 'operation-row-not-found',
            recognized: false,
          },
        ];
        for (const { wire, expected, recognized } of failures) {
          const input = Schema.decodeUnknownSync(finish.continuationCodec, {
            onExcessProperty: 'error',
          })(
            JSON.stringify({
              payload: { placedAt },
              outcome: { _tag: 'Failure', failure: wire, finalizedAt },
            }),
          );
          expect(input.payload.placedAt).toEqual(placedAt);
          expect(input.outcome._tag).toBe('Failure');
          if (input.outcome._tag !== 'Failure') {
            throw new Error('Expected a failure');
          }
          expect(input.outcome.finalizedAt).toEqual(finalizedAt);
          expect(
            matchZerospinErrorCode({
              failure: input.outcome.failure,
              onMatch: {
                'sold-out': known => ({ code: known.code, recognized: true }),
              },
              onUnknown: unknown => ({ code: unknown.code, recognized: false }),
            }),
          ).toEqual({ code: expected, recognized });
        }
        const invalid = JSON.stringify({
          payload: { placedAt },
          outcome: {
            _tag: 'Failure',
            failure: yield* encodeFailure(finish, finish.failures.stale.make()),
            finalizedAt,
          },
        });
        expect(() =>
          Schema.decodeUnknownSync(finish.continuationCodec)(invalid),
        ).toThrow();
      }),
  );

  it.effect(
    'rejects forged declarations and outgoing work from a continuation',
    () =>
      Effect.gen(function* () {
        const order = makeContract({
          definition: defineServiceContract('order'),
          version: 1,
          payload: {},
        });
        const declaration = {
          definition: defineServiceContract('finish'),
          version: 1,
          continues: order,
          models: {},
          operations: {},
          program: () => Effect.void,
        };
        const finish = makeContinuation(declaration);
        const destination = {
          service: defineService({ name: 'shop' }),
          version: 1,
        };
        const send = makeCommandOperation({
          destination,
          contract: order,
          continuation: finish,
        });
        const external = defineServiceExternalContract({
          name: 'charge',
          version: 1,
          payload: {},
          response: Schema.String,
        });
        const outgoing = [send, external.externalOperation];
        const forged = { ...send, continuation: finish };
        expect(() =>
          makeContract({
            definition: defineServiceContract('checkout'),
            version: 1,
            payload: {},
            operations: { send: forged },
          }),
        ).toThrow();
        expect(() =>
          Reflect.apply(makeActor, undefined, [
            {
              definition: defineServiceActor({ name: 'operator' }),
              version: 1,
              db: makeQueryDbVersion({ models: {} }),
              selections: {},
              authentication: {
                identity: makeIdentity({ userId: primitives.text() }),
                credentialsSchema: Schema.String,
                authenticate: () => Effect.die('unused'),
              },
              contracts: { finish },
            },
          ]),
        ).toThrow(/exact ordinary contract/);
        for (const operation of outgoing) {
          const props = { ...declaration, operations: { operation } };
          expect(() =>
            Reflect.apply(makeContinuation, undefined, [props]),
          ).toThrow(/local model/);
        }
        expect(() =>
          Reflect.apply(makeContinuation, undefined, [
            { ...declaration, payload: {} },
          ]),
        ).toThrow();
        expect(() =>
          Reflect.apply(makeContinuation, undefined, [
            { ...declaration, failures: { stale: Schema.String } },
          ]),
        ).toThrow();
        expect(() =>
          Reflect.apply(makeCommandOperation, undefined, [
            { destination, contract: order, continuation: { ...finish } },
          ]),
        ).toThrow(/exact/);
        expect(() =>
          Reflect.apply(makeExternalContract, undefined, [
            {
              definition: external,
              request: () => Effect.succeed('ok'),
              continuation: finish,
            },
          ]),
        ).toThrow(/exact/);
      }),
  );

  it.effect(
    'evaluates the frozen input with only the declared local operations',
    () =>
      Effect.gen(function* () {
        const order = makeContract({
          definition: defineServiceContract('order'),
          version: 1,
          payload: { item: primitives.text() },
          result: Schema.NumberFromString,
          operations: { create: purchase.operations.create },
          program: ({ payload, operations }) =>
            operations
              .create({ resourceId: 'pur_one', attributes: payload })
              .pipe(Effect.as(1)),
        });
        const receipt = makeModel({
          definition: defineModel({ name: 'receipt', abbreviation: 'rcp' }),
          version: 1,
          attributes: {
            item: primitives.text(),
            number: primitives.integer(),
            commandId: primitives.id({ abbreviation: 'cmd' }),
          },
          indexes: [],
        });
        const finish = makeContinuation({
          definition: defineServiceContract('finish'),
          version: 1,
          continues: order,
          models: { receipt: { model: receipt, fields: ['item'] } },
          operations: { create: receipt.operations.create },
          failures: {
            invalidNumber: ContractError.schema({
              code: 'invalid-receipt-number',
            }),
          },
          program: Effect.fn(function* ({
            commandId,
            payload,
            outcome,
            operations,
            failures,
          }) {
            if (outcome._tag !== 'Success') return;
            yield* operations.create({
              resourceId: 'rcp_one',
              attributes: {
                item: payload.item,
                number: outcome.success,
                commandId,
              },
            });
            if (outcome.success < 1) {
              return yield* failures.invalidNumber.make();
            }
          }),
        });
        const db = scopeContractReadDb(
          {
            db: {},
            aggregateResults: undefined,
            prepareRead: () => {
              throw new Error('Unexpected read');
            },
          },
          { receipt },
        );
        const payload = Schema.decodeUnknownSync(finish.continuationCodec)(
          '{"payload":{"item":"book"},"outcome":{"_tag":"Success","success":"7","finalizedAt":"2026-01-01T12:00:00.000Z"}}',
        );
        const command = {
          id: 'cmd_finish',
          serviceName: 'shop',
          serviceVersion: 1,
          commandName: 'finish',
          contractVersion: 1,
          payload,
          kind: 'continuation',
          origin: 'command',
          sourceIndex: 1,
          operationIndex: 0,
          declaration: { commandName: 'checkout', operationKey: 'send' },
        } as const;
        const refused = yield* Effect.flip(
          finish.evaluate({
            command: {
              ...command,
              payload: {
                ...payload,
                outcome: {
                  _tag: 'Success',
                  success: 0,
                  finalizedAt: new Date(0),
                },
              },
            },
            db,
          }),
        );
        expect(refused).toMatchObject({
          code: 'invalid-receipt-number',
          scope: 'contract',
        });
        const wire = yield* encodeCommandRefusal({
          contract: finish,
          cause: Cause.fail(refused),
        });
        const failure = yield* resolveFailure(finish, wire);
        expect(
          matchZerospinErrorCode({
            failure,
            onMatch: { 'invalid-receipt-number': error => error.code },
            onUnknown: () => 'unexpected',
          }),
        ).toBe('invalid-receipt-number');
        const mislabelled = yield* Effect.flip(
          finish.evaluate({
            command: { ...command, origin: 'external' },
            db,
          }),
        );
        expect(mislabelled).toMatchObject({
          code: 'command-continuation-unregistered',
        });
        const result = yield* finish.evaluate({ command, db });
        expect(result.operations[0]).toMatchObject({
          operationName: 'create',
          body: {
            attributes: { item: 'book', number: 7, commandId: command.id },
          },
        });
        const forged = {
          ...command,
          kind: 'system',
          origin: 'system',
        } as const;
        const rejected = yield* Effect.flip(
          finish.evaluate({ command: forged, db }),
        );
        expect(isZerospinError(rejected) && rejected.code).toBe(
          'command-continuation-unregistered',
        );

        const send = makeCommandOperation({
          destination: {
            service: defineService({ name: 'orders' }),
            version: 1,
          },
          contract: order,
          continuation: finish,
        });
        const checkout = makeContract({
          definition: defineServiceContract('checkout'),
          version: 1,
          payload: {},
          operations: { send },
          program: ({ operations }) =>
            operations.send({ payload: { item: 'book' } }),
        });
        const release = makeService({
          definition: defineService({ name: 'shop' }),
          version: 1,
          models: { receipt },
          contracts: { checkout },
        });
        const spec = makeReleaseSpec(release);
        expect(Schema.is(ReleaseSpecSchema)(spec)).toBe(true);
        expect(
          JSON.stringify(spec.contracts.finish?.[1]?.failureJsonSchema),
        ).toContain('"invalid-receipt-number"');
        expect(spec.contracts.finish?.[1]?.resultJsonSchema).toBeNull();
      }),
  );
});
