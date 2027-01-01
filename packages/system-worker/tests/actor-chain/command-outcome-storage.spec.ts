import { describe, expect, it } from '@effect/vitest';
import {
  decodeCommandOutcomeColumns,
  encodeCommandOutcomeColumns,
} from '@zerospin/core/contracts/commandOutcomeColumns';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.js';
import { aggregateVersionArchiveDbConfig } from '../../src/AggregateVersionArchive/aggregateVersionArchiveDbConfig.js';
import {
  decodeAggregateEvaluatedCommandRow,
  encodeAggregateEvaluatedCommandRow,
} from '../../src/AggregateVersionChain/evaluatedAggregateCommand.js';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.js';
import {
  encodeSettlementColumns,
  restoreSettlementRow,
} from '../../src/commandOperations/settlementStorage.js';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.js';
import { serviceVersionArchiveDbConfig } from '../../src/ServiceVersionArchive/serviceVersionArchiveDbConfig.js';
import {
  decodeServiceEvaluatedCommandRow,
  encodeServiceEvaluatedCommandRow,
} from '../../src/ServiceVersionChain/evaluatedServiceCommand.js';
import { serviceVersionRepoDbConfig } from '../../src/ServiceVersionRepo/serviceVersionRepoDbConfig.js';

const layouts = [
  {
    name: 'Aggregate Chain',
    dbConfig: aggregateChainDbConfig,
    table: 'commands',
    required: 0,
  },
  {
    name: 'Service Chain',
    dbConfig: serviceChainDbConfig,
    table: 'commands',
    required: 0,
  },
  {
    name: 'Aggregate Archive',
    dbConfig: aggregateVersionArchiveDbConfig,
    table: 'commands',
    required: 1,
  },
  {
    name: 'Service Archive',
    dbConfig: serviceVersionArchiveDbConfig,
    table: 'commands',
    required: 1,
  },
  {
    name: 'Aggregate publication',
    dbConfig: aggregateVersionRepoDbConfig,
    table: 'aggregateVersionChainOutbox',
    required: 1,
  },
  {
    name: 'Service publication',
    dbConfig: serviceVersionRepoDbConfig,
    table: 'serviceVersionChainOutbox',
    required: 1,
  },
] as const;

describe('fixed execution outcome storage', () => {
  it.effect(
    'keeps refusal separate from execution and rejects mixed evidence',
    () =>
      Effect.gen(function* () {
        const refusal = { _tag: 'AdmissionRefused' } as const;
        const row = encodeSettlementColumns(refusal);
        expect(row).toEqual({
          admissionRefused: 1,
          disposition: null,
          result: null,
          finalizedAt: null,
        });
        expect(yield* restoreSettlementRow({ sourceIndex: 3, ...row })).toEqual(
          { sourceIndex: 3, destinationOutcome: refusal },
        );
        expect(
          (yield* Effect.result(
            restoreSettlementRow({
              ...row,
              ...encodeCommandOutcomeColumns({
                _tag: 'Success',
                success: null,
                finalizedAt: new Date(10),
              }),
            }),
          ))._tag,
        ).toBe('Failure');
      }),
  );
  for (const { name, dbConfig, table, required } of layouts) {
    it.effect(`${name} stores independent outcome columns`, () =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({ dbConfig });
        const columns = db.all<{ name: string; type: string; notnull: number }>(
          sql`PRAGMA table_info(${sql.identifier(table)})`,
        );
        expect(
          columns
            .filter(column =>
              ['outcome', 'disposition', 'result', 'finalizedAt'].includes(
                column.name,
              ),
            )
            .map(column => [column.name, column.type, column.notnull]),
        ).toEqual([
          ['disposition', 'TEXT', required],
          ['result', 'TEXT', required],
          ['finalizedAt', 'INTEGER', required],
        ]);
      }),
    );
  }

  const evaluation = {
    origin: 'direct',
    id: 'cmd_original',
    commandName: 'record',
    contractVersion: 1,
    payload: '{}',
    dispositionChainHash: 'b'.repeat(64),
    operations: [],
  } as const;

  it.effect(
    'restores an exact Aggregate result and hash from an Archive row',
    () =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: aggregateVersionArchiveDbConfig,
        });
        const { schema, tables } = aggregateVersionArchiveDbConfig;
        const evaluated: IEvaluatedAggregateCommand = {
          ...evaluation,
          aggregateIndex: 1,
          aggregateId: 'acc_original',
          aggregateName: 'account',
          aggregateVersion: 1,
          outcome: {
            _tag: 'Success',
            success: null,
            finalizedAt: new Date(1234),
          },
        };
        db.insert(schema.commands)
          .values(
            yield* tables.commands.encodeRow(
              encodeAggregateEvaluatedCommandRow(evaluated),
            ),
          )
          .run();
        const stored = db.select().from(schema.commands).get()!;
        expect(stored).toMatchObject({
          disposition: 'Success',
          result: 'null',
          finalizedAt: 1234,
        });
        expect(
          yield* tables.commands
            .decodeRow(stored)
            .pipe(Effect.flatMap(decodeAggregateEvaluatedCommandRow)),
        ).toEqual(evaluated);
      }),
  );

  it.effect(
    'restores an exact Service failure and hash from an Archive row',
    () =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: serviceVersionArchiveDbConfig,
        });
        const { schema, tables } = serviceVersionArchiveDbConfig;
        const failure = {
          _tag: 'ZerospinError',
          message: 'Reserved',
          code: 'already-reserved',
          status: null,
          extra: null,
        } as const;
        const evaluated: IEvaluatedServiceCommand = {
          ...evaluation,
          serviceIndex: 1,
          serviceName: 'reservations',
          serviceVersion: 1,
          outcome: { _tag: 'Failure', failure, finalizedAt: new Date(5678) },
        };
        db.insert(schema.commands)
          .values(
            yield* tables.commands.encodeRow(
              encodeServiceEvaluatedCommandRow(evaluated),
            ),
          )
          .run();
        const stored = db.select().from(schema.commands).get()!;
        expect(stored).toMatchObject({
          disposition: 'Failure',
          finalizedAt: 5678,
        });
        expect(JSON.parse(stored.result)).toEqual(failure);
        expect(
          yield* tables.commands
            .decodeRow(stored)
            .pipe(Effect.flatMap(decodeServiceEvaluatedCommandRow)),
        ).toEqual(evaluated);
      }),
  );

  it('distinguishes complete JSON null from SQL NULL and refuses torn outcomes', () => {
    const outcome = {
      _tag: 'Success',
      success: null,
      finalizedAt: new Date(123),
    } as const;
    const columns = encodeCommandOutcomeColumns(outcome);
    expect(columns).toEqual({
      disposition: 'Success',
      result: 'null',
      finalizedAt: 123,
    });
    expect(decodeCommandOutcomeColumns(columns)).toEqual(outcome);
    expect(
      decodeCommandOutcomeColumns(encodeCommandOutcomeColumns(null)),
    ).toBeNull();
    expect(() =>
      decodeCommandOutcomeColumns({ ...columns, finalizedAt: null }),
    ).toThrow();
  });
});
