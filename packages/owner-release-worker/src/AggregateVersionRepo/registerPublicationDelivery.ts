import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { publicationDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/selectionPublications';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { asc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

/** Retain only unacknowledged input. The Service Chain owns the replay history. */
export function registerPublicationDelivery(
  actor: string,
  registry: IRecoveryRegistry,
  db: IDb,
  key: {
    systemId: string;
    aggregateName: string;
    aggregateVersion: number;
    aggregateId: string;
  },
) {
  const table = publicationDbConfig.schema.selectionPublications;
  const next = () =>
    db
      .select()
      .from(table)
      .where(eq(table.actorName, actor))
      .orderBy(asc(table.sourceIndex), asc(table.id))
      .limit(1)
      .get();
  registry.register(
    `selectionPublications/${actor}`,
    Effect.gen(function* () {
      // Serialize retries so a lost reply cannot be overtaken by a later delta.
      for (let count = 0; count < 32; count++) {
        const row = next();
        if (!row) return;
        const {
          id,
          sourceIndex,
          modelName,
          actorName,
          actorVersion,
          ...command
        } = yield* publicationDbConfig.tables.selectionPublications
          .decodeRow(row)
          .pipe(
            mapParseError({
              code: 'aggregate-evaluated-command-invalid',
              prefix: 'Invalid pending selection publication',
            }),
          );
        const chain = yield* getServiceChain({
          key: { systemId: key.systemId, serviceName: command.serviceName },
        });
        const acknowledgement = yield* Effect.promise(() =>
          chain.admitAggregateSelection({
            source: { ...key, modelName, actorName, actorVersion },
            position: { sourceIndex, operationIndex: 0 },
            command,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        if (
          acknowledgement.acknowledgedSourceIndex !== sourceIndex ||
          acknowledgement.acknowledgedOperationIndex !== 0
        ) {
          return yield* makeZerospinError('service-command-producer-mismatch');
        }
        db.delete(table).where(eq(table.id, id)).run();
      }
    }),
    () => next() !== undefined,
  );
}
