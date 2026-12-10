import { RoutePattern } from '@remix-run/route-pattern';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { counter } from './aggregate-host.browser.ts';

export const contractReads: number[] = [];
export const counterTable = makeDrizzleSchemaFromTable(counter.table);
const increment = makeAggregateContractRelease(
  defineAggregateContract('increment'),
  {
    version: 1,
    payload: {},
    result: Schema.Number,
    models: { counter: { model: counter, fields: ['amount'] } },
    operations: { update: counter.operations.update },
    program: Effect.fn('standaloneSyncFixture.increment')(function* ({
      db,
      operations,
    }) {
      let suspended = false;
      queueMicrotask(() => {
        suspended = true;
      });
      const row = yield* findFirst({
        db,
        model: db.models.counter,
        where: { id: { eq: 'cnt_host' } },
      });
      if (suspended) {
        throw new Error('Standalone contract suspended during findFirst');
      }
      if (!row) throw new Error('Missing fixture counter');
      contractReads.push(row.amount);
      yield* operations.update({
        resourceId: row.id,
        attributes: { amount: row.amount + 1 },
      });
      return row.amount + 1;
    }),
  },
);

export const definition = makeAggregateSessionDefinition<ISystem>()({
  systemName: 'standalone',
  aggregateName: 'draft',
  aggregateVersion: 1,
  actorName: 'guest',
  actorVersion: 1,
  sessionName: 'counter',
  claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
  models: { counter },
  contracts: { increment },
});

/** Use the same run ID for two documents and their replacement owner. */
export async function openCounter(runId: string, workerUrl: string) {
  if (!/^standalone-sync-[a-z0-9-]+$/.test(runId)) {
    throw new Error('Disposable fixture ID required');
  }
  const session = makeStandaloneAggregateSession({
    definition,
    sharedWorkerUrl: workerUrl,
    claims: { aggregateId: runId },
    backupPath: RoutePattern.parse(`/${runId}`),
    resources: {
      counter: [
        {
          modelName: 'counter',
          version: 1,
          id: 'cnt_host',
          amount: 7,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
    },
  });
  await session.initialize();
  const entry =
    session.sessionId &&
    zerospinDevtoolsStore
      .getState()
      .aggregateSessionsById.get(session.sessionId);
  if (!entry?.pushNow || !entry.setPushPaused) {
    throw new Error('Standalone session controls unavailable');
  }
  const { pushNow, setPushPaused } = entry;
  return {
    session,
    pushNow,
    setPushPaused,
    read() {
      const state = session.store.getState();
      const db = state.initialized?.db;
      if (!db) throw new Error('Standalone session is uninitialized');
      return {
        amount: db.select().from(counterTable).get()?.amount,
        index: state.aggregateIndex,
        node: state.nodeState,
        status: state.status,
      };
    },
  };
}

export { stageAggregateSessionCommand };
