import { assert, expect, it } from '@effect/vitest';
import { prepareCommandSettlement } from '@zerospin/core/contracts/buildCommandContinuation';
import { prepareCommandOperation } from '@zerospin/core/contracts/prepareCommandOperation';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { encodeError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { describe, vi } from 'vitest';

import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { makeCommandDeliveryQueue } from '../../../packages/system-worker/src/commandOperations/makeCommandDeliveryQueue.ts';
import {
  prepareCommandContinuation,
  verifyCommandDeliveryOperation,
} from '../../../packages/system-worker/src/commandOperations/prepareCommandContinuation.ts';
import {
  encodeSettlementColumns,
  restoreSettlementRow,
} from '../../../packages/system-worker/src/commandOperations/settlementStorage.ts';
import {
  admitCommandContinuation,
  readVerifiedCommandDelivery,
} from '../../../packages/system-worker/src/ServiceChain/admitCommandContinuation.ts';
import { appendServiceCommand } from '../../../packages/system-worker/src/ServiceChain/appendServiceCommand.ts';
import { compactServiceHistory } from '../../../packages/system-worker/src/ServiceChain/compactServiceHistory.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { recordOriginalCommandOutcomeTx } from '../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { accountV1 } from '../../../packages/system-worker/tests/chain-command-delivery/accountV1.ts';
import { accountV2 } from '../../../packages/system-worker/tests/chain-command-delivery/accountV2.ts';
import { dispatcherV1 } from '../../../packages/system-worker/tests/chain-command-delivery/dispatcherV1.ts';
import { reservationsV2 } from '../../../packages/system-worker/tests/chain-command-delivery/reservationsV2.ts';

vi.mock(
  '../../../packages/system-worker/src/commandOperations/checkCommandSettlement.js',
  () => ({
    checkCommandSettlement: (release: IOwnerRelease, input: unknown) =>
      prepareCommandSettlement(
        'aggregateName' in release ? accountV1 : dispatcherV1,
        input,
      ),
  }),
);

vi.mock(
  '../../../packages/system-worker/src/ownerOperations/getEmittingSystemSpec.js',
  () => ({
    getEmittingSystemSpec: () =>
      Effect.succeed(
        makeSystemSpec({
          system: makeSystem({
            name: 'settlement',
            aggregates: {
              account: { releases: { 1: accountV1, 2: accountV2 } },
            },
            services: {
              dispatcher: { releases: { 1: dispatcherV1 } },
              reservations: { releases: { 2: reservationsV2 } },
            },
          }),
        }),
      ),
  }),
);

describe('AggregateChain settlement after compaction', () => {
  const declaration = {
    commandName: 'dispatchWithContinuation',
    operationKey: 'reserve',
  };
  const destination = {
    serviceName: 'reservations',
    serviceVersion: 2,
    commandName: 'createReservation',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId: 'rsv_one', expiresAt: 60000 }),
  };
  const continuation = {
    commandName: 'completeAggregateReservation',
    version: 1,
  };
  it.effect.each([
    {
      reason: 'unknown key',
      declaration: { ...declaration, operationKey: 'unknown' },
    },
    {
      reason: 'another parent',
      declaration: { ...declaration, commandName: 'dispatchWork' },
    },
    {
      reason: 'wrong extension',
      declaration: { ...declaration, extension: true as const },
    },
    { reason: 'wrong owner version', ownerVersion: 2 },
    { reason: 'withdrawn operation', aggregateVersion: 2, ownerVersion: 2 },
    {
      reason: 'wrong destination release',
      destination: { ...destination, serviceVersion: 1 },
    },
    {
      reason: 'wrong destination contract',
      destination: { ...destination, commandName: 'confirmReservation' },
    },
    {
      reason: 'wrong contract version',
      destination: { ...destination, contractVersion: 2 },
    },
    {
      reason: 'wrong continuation version',
      continuation: { ...continuation, version: 2 },
    },
    {
      reason: 'a frozen payload with the wrong field type',
      destination: {
        ...destination,
        payload: '{"reservationId":"rsv_one","expiresAt":"60000"}',
      },
      code: 'validate-command-payload-failed',
    },
  ])('rejects $reason before allocating a position', input =>
    Effect.gen(function* () {
      const key = { aggregateName: 'account', aggregateId: 'acc_one' };
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      const { commandProgress, commands, commandOperationOutbox } =
        aggregateChainDbConfig.schema;
      const table = aggregateChainDbConfig.tables.commandOperationOutbox;
      const progress = {
        singleton: 1,
        aggregateName: key.aggregateName,
        admittedThroughIndex: 1,
        finalizedThroughIndex: 1,
        compactedThroughIndex: 1,
        lastUuidV7: null,
      };
      db.insert(commandProgress).values(progress).run();
      const pending = yield* table.encodeRow({
        aggregateIndex: 1,
        aggregateVersion: input.aggregateVersion ?? 1,
        parentCommandId: 'cmd_parent',
        operationIndex: 0,
        ...encodeSettlementColumns({ _tag: 'AdmissionRefused' }),
        command: {
          type: 'service',
          command: input.destination ?? destination,
          continuation: {
            ownerVersion: input.ownerVersion ?? 1,
            declaration: input.declaration ?? declaration,
          },
        },
        continuation: input.continuation ?? continuation,
      });
      db.insert(commandOperationOutbox).values(pending).run();
      const { aggregateIndex: sourceIndex, ...delivery } = yield* table
        .decodeRow(pending)
        .pipe(Effect.flatMap(restoreSettlementRow));
      const preparation = {
        release: {
          aggregateName: key.aggregateName,
          aggregateVersion: delivery.aggregateVersion,
        },
        delivery: { ...delivery, sourceIndex },
      };
      const result = yield* Effect.result(
        verifyCommandDeliveryOperation(preparation).pipe(
          Effect.andThen(() => prepareCommandContinuation(preparation)),
        ),
      );
      expect(result).toMatchObject({
        _tag: 'Failure',
        failure: { code: input.code ?? 'command-continuation-unregistered' },
      });
      expect(db.select().from(commandProgress).get()).toEqual(progress);
      expect(db.select().from(commands).all()).toEqual([]);
      expect(db.select().from(commandOperationOutbox).all()).toEqual([pending]);
    }),
  );
});

describe('ServiceChain settlement after compaction', () => {
  // 1. Compact the parent. 2. Save the refusal. 3. Admit one private child.
  it.effect.each([
    {
      operationKey: 'reserveWithOffset',
      extension: true,
      parentCheck: 'compacted',
      forged: false,
    },
    {
      operationKey: 'reserve',
      extension: true,
      parentCheck: 'compacted',
      forged: true,
    },
    {
      operationKey: 'reserve',
      extension: false,
      parentCheck: 'compacted',
      forged: true,
    },
    {
      operationKey: 'reserveWithOffset',
      extension: true,
      parentCheck: 'forged before admission',
      forged: true,
    },
    {
      operationKey: 'reserveWithOffset',
      extension: true,
      parentCheck: 'changed during admission',
      forged: true,
    },
  ])(
    'checks $operationKey with extension = $extension and parent $parentCheck',
    ({ operationKey, extension, parentCheck, forged }) =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: serviceChainDbConfig,
        });
        const { commandOperationOutbox, commands, replaySubscribers } =
          serviceChainDbConfig.schema;
        const table = serviceChainDbConfig.tables.commandOperationOutbox;
        const key = { serviceName: 'dispatcher' };
        const payload = { reservationId: 'rsv_one', expiresAt: 1 } as const;
        // 1 — The outbox retains the operation after publication releases the parent.
        const parent = db.transaction(tx =>
          Effect.runSync(
            appendServiceCommand(tx, {
              ...key,
              serviceVersion: 1,
              commandName: 'dispatchWithContinuation',
              contractVersion: 1,
              payload: JSON.stringify(payload),
              origin: 'direct',
            }),
          ),
        );
        const command = yield* prepareCommandOperation({
          sourceRelease: dispatcherV1,
          declaration: { commandName: parent.commandName, extension: true },
          operation:
            yield* dispatcherV1.extensions.dispatchWithContinuation.operations.reserveWithOffset.make(
              { payload },
            ),
        });
        const recorded = structuredClone(command);
        if (!extension) {
          Reflect.deleteProperty(
            recorded.continuation!.declaration,
            'extension',
          );
        }
        Reflect.set(
          recorded.continuation!.declaration,
          'operationKey',
          operationKey,
        );
        recordOriginalCommandOutcomeTx(
          db,
          [1],
          [
            {
              ...parent,
              outcome: {
                _tag: 'Success',
                success: null,
                finalizedAt: new Date(1000),
              },
              dispositionChainHash: 'a'.repeat(64),
              operations: [
                {
                  operationName: 'command',
                  operationIndex: 0,
                  command: recorded,
                  continuation: {
                    commandName: 'completeExtendedReservation',
                    version: 1,
                  },
                },
              ],
            },
          ],
          key,
        );
        if (parentCheck === 'compacted') {
          db.transaction(tx => {
            tx.insert(replaySubscribers)
              .values({
                serviceVersion: 1,
                acknowledgedServiceIndex: 1,
                initializationThroughIndex: 0,
                pendingBranchFloor: null,
                listed: true,
              })
              .run();
            compactServiceHistory(tx);
          });
          expect(db.select().from(commands).all()).toEqual([]);
        }
        if (parentCheck === 'forged before admission') {
          db.update(commandOperationOutbox)
            .set({ parentCommandId: 'cmd_other' })
            .run();
        }
        const attempts: Effect.Effect<void, unknown>[] = [];
        const admit = vi.fn(() =>
          Effect.gen(function* () {
            if (parentCheck === 'changed during admission') {
              db.update(commandOperationOutbox)
                .set({ parentCommandId: 'cmd_other' })
                .run();
            }
            const admissionFailure = yield* encodeError(
              makeZerospinError('command-admission-grant-invalid'),
            );
            return { admissionFailure };
          }),
        );
        const queue = makeCommandDeliveryQueue({
          db,
          source: { ...key, systemId: 'system' },
          background: (effect: Effect.Effect<void, unknown>) =>
            attempts.push(effect),
          commitWithRecovery: effect => effect,
          outboxTable: commandOperationOutbox,
          indexColumnName: 'serviceIndex',
          readPending: () =>
            db
              .select()
              .from(commandOperationOutbox)
              .all()
              .map(row => {
                const { serviceIndex: sourceIndex, ...delivery } =
                  Effect.runSync(
                    table
                      .decodeRow(row)
                      .pipe(Effect.flatMap(restoreSettlementRow)),
                  );
                return { ...delivery, sourceIndex };
              }),
          verify: (source, delivery) =>
            readVerifiedCommandDelivery({ db: source, delivery }).pipe(
              Effect.map(Boolean),
            ),
          admit,
          emittingRelease: delivery => ({
            ...key,
            serviceVersion: delivery.serviceVersion,
          }),
          acknowledge: (delivery, continuation) =>
            admitCommandContinuation(db, {
              key,
              delivery,
              continuation,
              commitWithRecovery: effect => effect,
            }),
        });
        // 2 — The destination proof is durable before child admission starts.
        yield* queue.deliver;
        const settled = yield* Effect.result(Effect.all(attempts.splice(0)));
        const pending = db.select().from(commandOperationOutbox).get();
        if (forged) {
          expect(settled).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'command-continuation-unregistered' },
          });
          expect(pending).toMatchObject({
            parentCommandId:
              parentCheck === 'compacted' ? parent.id : 'cmd_other',
            ...encodeSettlementColumns(null),
          });
          expect(attempts).toEqual([]);
          expect(admit).toHaveBeenCalledTimes(
            parentCheck === 'changed during admission' ? 1 : 0,
          );
          expect(db.select().from(commands).all()).toHaveLength(
            parentCheck === 'compacted' ? 0 : 1,
          );
          expect(
            db
              .select()
              .from(serviceChainDbConfig.schema.admissionPosition)
              .get()?.lastIndex,
          ).toBe(1);
          return;
        }
        expect(settled._tag).toBe('Success');
        expect(pending).toMatchObject({
          parentCommandId: parent.id,
          admissionRefused: 1,
          disposition: null,
          result: null,
          finalizedAt: null,
        });
        if (!pending) expect.fail('Missing settled operation');
        const { serviceIndex: sourceIndex, ...delivery } = yield* table
          .decodeRow(pending)
          .pipe(Effect.flatMap(restoreSettlementRow));
        const continuation = yield* prepareCommandContinuation({
          release: { ...key, serviceVersion: delivery.serviceVersion },
          delivery: { ...delivery, sourceIndex },
        });
        const wrongParent = yield* Effect.flip(
          admitCommandContinuation(db, {
            key,
            continuation,
            delivery: {
              ...delivery,
              sourceIndex,
              parentCommandId: 'cmd_other',
            },
            commitWithRecovery: effect => effect,
          }),
        );
        expect(wrongParent).toMatchObject({
          code: 'command-continuation-unregistered',
        });
        expect(db.select().from(commands).all()).toEqual([]);
        expect(db.select().from(commandOperationOutbox).get()).toEqual(pending);
        // 3 — The frozen operation still identifies its private extension.
        yield* Effect.all(attempts.splice(0));
        expect(queue.pending()).toBe(false);
        expect(admit).toHaveBeenCalledTimes(1);
        const rows = db.select().from(commands).all();
        expect(rows).toHaveLength(1);
        const child = readServiceCommandOccurrence(rows[0]!, key);
        expect(child).toMatchObject({
          origin: 'continuation',
          sourceIndex: 1,
          operationIndex: 0,
          serviceIndex: 2,
          commandName: 'completeExtendedReservation',
          declaration: {
            commandName: parent.commandName,
            extension: true,
            operationKey: 'reserveWithOffset',
          },
        });
        expect(child).not.toHaveProperty('parentCommandId');
        expect(child.id).not.toBe(parent.id);
        assert(child.origin === 'continuation');
        expect(JSON.parse(child.payload!)).toEqual({
          payload,
          outcome: { _tag: 'AdmissionRefused' },
        });
      }),
  );
});
