import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import type {
  IAnyContracts,
  IContractRelease,
} from '@zerospin/core/contracts/types';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, asc, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { commandScheduleDbConfig } from './commandScheduleTables.js';

const { commandSchedules } = commandScheduleDbConfig.schema;
const decodePayloadFields = Schema.decodeSync(
  Schema.fromJsonString(Schema.JsonObject),
);

export function makeCommandScheduleOperations(props: {
  tx: ITx;
  sourceIndex: number;
  contracts: IAnyContracts | undefined;
}) {
  const { tx, sourceIndex, contracts } = props;
  return {
    scheduleCommand: (
      contract: IContractRelease,
      input: {
        key: string;
        at: number;
        payload: unknown;
      },
    ) =>
      Effect.gen(function* () {
        const { key, at, payload } = input;
        if (
          !key ||
          !Number.isSafeInteger(at) ||
          at < 0 ||
          contracts?.[contract.commandName] !== contract
        ) {
          return yield* makeZerospinError('command-schedule-invalid');
        }
        const encoded = yield* encodePayload(contract, {
          version: contract.version,
          payload,
        });
        const row = yield* commandScheduleDbConfig.tables.commandSchedules
          .encodeRow({
            key,
            sourceIndex,
            dueAt: at,
            commandName: contract.commandName,
            contractVersion: contract.version,
            payload: decodePayloadFields(encoded),
          })
          .pipe(
            mapParseError({
              code: 'command-schedule-invalid',
              prefix: 'Invalid pending scheduled command',
            }),
          );
        tx.insert(commandSchedules)
          .values(row)
          .onConflictDoUpdate({ target: commandSchedules.key, set: row })
          .run();
      }),
    cancelScheduledCommand: (key: string) =>
      Effect.gen(function* () {
        if (!key) return yield* makeZerospinError('command-schedule-invalid');
        tx.delete(commandSchedules).where(eq(commandSchedules.key, key)).run();
      }),
  };
}

export function retireCommandSchedule(
  db: Pick<IDb, 'delete'>,
  occurrence: { key: string; sourceIndex: number },
) {
  db.delete(commandSchedules)
    .where(
      and(
        eq(commandSchedules.key, occurrence.key),
        eq(commandSchedules.sourceIndex, occurrence.sourceIndex),
      ),
    )
    .run();
}

export function readDueCommandSchedule(db: IDb, now: number) {
  return db
    .select()
    .from(commandSchedules)
    .where(lte(commandSchedules.dueAt, now))
    .orderBy(asc(commandSchedules.dueAt), asc(commandSchedules.key))
    .get();
}
