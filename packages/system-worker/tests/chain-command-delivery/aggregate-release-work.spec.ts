import { expect, it } from '@effect/vitest';
import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from '@zerospin/core/contracts/CommandOutcomeSchema';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { emptyTelemetryBatch } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { compactAggregateHistory } from '../../src/AggregateChain/compactAggregateHistory.ts';
import { inspectAggregateReleaseWork } from '../../src/AggregateChain/inspectAggregateReleaseWork.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import type { IAggregateVersionRepo } from '../../src/AggregateVersionRepo/types.ts';

const inspectPendingInvocations =
  vi.fn<IAggregateVersionRepo['inspectPendingInvocations']>();
vi.mock('../../src/AggregateVersionRepo/getAggregateVersionRepo.js', () => ({
  getAggregateVersionRepo: () => Effect.succeed({ inspectPendingInvocations }),
}));

const source = {
  systemId: 'system',
  aggregateName: 'account',
  aggregateId: 'acc_source',
};

it.effect.each([1, 2])(
  'holds account v%i and the destination account v1 until the other instance returns its command outcome',
  sourceVersion =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      const {
        commandProgress,
        commands,
        commandOperationOutbox,
        replaySubscribers,
      } = aggregateChainDbConfig.schema;
      db.insert(commandProgress)
        .values({
          singleton: 1,
          aggregateName: source.aggregateName,
          admittedThroughIndex: 6,
          finalizedThroughIndex: 6,
          compactedThroughIndex: 6,
        })
        .run();
      const parent = db.transaction(tx =>
        Effect.runSync(
          appendAggregateCommand(tx, {
            kind: 'actor',
            origin: 'system',
            actorName: 'system',
            actorVersion: 1,
            aggregateName: source.aggregateName,
            aggregateId: source.aggregateId,
            aggregateVersion: sourceVersion,
            commandName: 'dispatch',
            contractVersion: 1,
            payload: '{}',
          }),
        ),
      );
      const outcome: ICommandOutcome = {
        result: { _tag: 'Success', success: null },
        finalizedAt: new Date('2026-12-04T00:00:00.000Z'),
      };
      recordOriginalCommandOutcomeTx(
        db,
        [parent.aggregateIndex],
        [
          {
            ...parent,
            outcome,
            dispositionChainHash: 'a'.repeat(64),
            operations: [
              {
                operationName: 'command',
                operationIndex: 0,
                command: {
                  type: 'aggregate',
                  command: {
                    aggregateName: 'account',
                    contractVersion: 1,
                    payload: '{}',

                    aggregateVersion: 1,
                    aggregateId: 'acc_destination',
                    commandName: 'receiveCommand',
                  },
                },
              },
            ],
          },
        ],
        source,
      );
      db.transaction(tx => {
        tx.insert(replaySubscribers)
          .values({
            aggregateVersion: sourceVersion,
            initializationThroughIndex: 0,
            acknowledgedAggregateIndex: parent.aggregateIndex,
          })
          .run();
        compactAggregateHistory(tx, [sourceVersion]);
      });
      expect(db.select().from(commands).all()).toEqual([]);

      const pending = [
        {
          step: 'recorded-command-awaiting-destination-outcome',
          operationIndex: 0,
          aggregateIndex: 7,
          destinationAggregateId: 'acc_destination',
        },
      ];
      expect(yield* inspectAggregateReleaseWork(db, source, 1)).toEqual(
        pending,
      );
      expect(yield* inspectAggregateReleaseWork(db, source, 2)).toEqual(
        sourceVersion === 2 ? pending : [],
      );

      db.update(commandOperationOutbox)
        .set({
          destinationOutcome: Schema.encodeSync(
            Schema.fromJsonString(CommandOutcomeSchema),
          )(outcome),
        })
        .run();
      expect(yield* inspectAggregateReleaseWork(db, source, 1)).toEqual([]);
      expect(yield* inspectAggregateReleaseWork(db, source, 2)).toEqual([]);
    }),
);

it.effect(
  'probes the executor from the first assignment and keeps reporting an outage after the Chain has compacted',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      inspectPendingInvocations
        .mockReset()
        .mockRejectedValue(new Error('AggregateVersionRepo unavailable'));
      const unavailable = {
        step: 'executor-inspection-unavailable',
        executorRepoName: 'avr_system/acc_source/account/1',
      };
      expect(yield* inspectAggregateReleaseWork(db, source, 1)).toEqual([]);
      expect(inspectPendingInvocations).not.toHaveBeenCalled();

      const {
        commandProgress,
        externalInvocationProgress,
        externalOperationOutbox,
      } = aggregateChainDbConfig.schema;
      const assignment =
        yield* aggregateChainDbConfig.tables.externalOperationOutbox.encodeRow({
          aggregateVersion: 1,
          enqueueIndex: 1,
          parentCommandId: 'cmd_external',
          operationIndex: 0,
          externalContractName: 'lookup',
          externalContractVersion: 1,
          payload: {},
          parentAggregateIndex: 5,
        });
      db.transaction(tx => {
        tx.insert(externalInvocationProgress)
          .values({
            aggregateVersion: 1,
            lastEnqueueIndex: 1,
            acknowledgedEnqueueIndex: 0,
          })
          .run();
        tx.insert(externalOperationOutbox).values(assignment).run();
      });

      expect(yield* inspectAggregateReleaseWork(db, source, 1)).toEqual([
        {
          step: 'assignment-awaiting-enqueue-acknowledgement',
          parentCommandId: 'cmd_external',
          operationIndex: 0,
          enqueueIndex: 1,
          aggregateIndex: 5,
        },
        unavailable,
      ]);

      db.transaction(tx => {
        tx.update(externalInvocationProgress)
          .set({ acknowledgedEnqueueIndex: 1 })
          .run();
        tx.delete(externalOperationOutbox).run();
        tx.insert(commandProgress)
          .values({
            singleton: 1,
            aggregateName: source.aggregateName,
            admittedThroughIndex: 6,
            finalizedThroughIndex: 6,
            compactedThroughIndex: 6,
          })
          .run();
      });
      expect(yield* inspectAggregateReleaseWork(db, source, 1)).toEqual([
        unavailable,
      ]);
      const conflict = {
        step: 'conflict',
        enqueueIndex: 1,
        parentCommandId: 'cmd_external',
        operationIndex: 0,
        conflict: {
          _tag: 'ZerospinError',
          code: 'external-continuation-content-conflict',
          message: 'Stored submission differs from the admitted command',
          status: null,
          extra: {
            aggregateIndex: 6,
            parentCommandId: 'cmd_external',
            operationIndex: 0,
          },
        },
      } as const;
      inspectPendingInvocations.mockResolvedValue({
        result: { _tag: 'Success', success: [conflict] },
        telemetry: emptyTelemetryBatch(),
      });
      expect(yield* inspectAggregateReleaseWork(db, source, 1)).toEqual([
        conflict,
      ]);
    }),
);
