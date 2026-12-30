import type {
  IActorDelta,
  IAggregateSessionDefinition,
} from '@zerospin/core/aggregateSession/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import type { ISqliteClient, ITx } from '@zerospin/core/drizzle/types';
import { applySelectedResourcesTx } from '@zerospin/core/Node/applySelectedResourcesTx';
import { makeStandaloneContractReads } from '@zerospin/core/StandaloneNode/makeStandaloneContractReads';
import * as Effect from 'effect/Effect';

/** IndexedDB-backed SQLite is asynchronous. Give synchronous contracts a copy
 * of the last committed rows, refreshed under the same gate as execution. */
export async function makeCommittedContractReads(props: {
  sessionDefinition: IAggregateSessionDefinition;
  openMemory?: (() => Promise<ISqliteClient>) | undefined;
}) {
  const { sessionDefinition, openMemory = makeInMemorySQLite3 } = props;
  const client = await openMemory();
  const close = () => {
    client.sqlite3.close(client.db);
  };
  try {
    const config = makeResourceDbConfig(sessionDefinition);
    const resources = makeSqliteDrizzle(client, config);
    Effect.runSync(
      provisionDb({ db: resources, definition: config.definition }),
    );
    const refresh = makeTx('refreshCommittedContractReads')(function* (
      tx: ITx,
      delta: IActorDelta,
      replace: boolean,
    ) {
      yield* applySelectedResourcesTx({
        tx,
        sessionDefinition,
        delta,
        replace,
      });
    });
    return {
      withContractReads: makeStandaloneContractReads({
        resources,
        sessionDefinition,
      }),
      replace(upserted: IActorDelta['upserted']) {
        Effect.runSync(refresh(resources, { upserted, deleted: [] }, true));
      },
      apply(delta: IActorDelta) {
        if (delta.upserted.length || delta.deleted.length) {
          Effect.runSync(refresh(resources, delta, false));
        }
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
