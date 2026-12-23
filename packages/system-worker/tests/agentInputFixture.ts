import type {
  AggregateAgentRepo,
  ServiceAgentRepo,
} from '@zerospin/agent-worker/AgentRepos';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IRpcEnvelope } from '@zerospin/logger';
import { runInDurableObject } from 'cloudflare:test';
import { sql } from 'drizzle-orm';

import type { IFanoutDelivery } from '../src/makeFanoutQueue/makeFanoutQueue.ts';

import { readPendingAgentOccurrences } from './readPendingAgentOccurrences.ts';

export async function readAgentInputPages<
  ROW extends { dispositionChainHash: string },
>(history: {
  getEvaluatedCommandPage(input: {
    afterIndex: number;
  }): Promise<IRpcEnvelope<IFanoutDelivery<ROW>>>;
}) {
  const { result } = await history.getEvaluatedCommandPage({ afterIndex: 0 });
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  const { rows, lastIndex } = result.success;
  return {
    prefix: { rows: rows.slice(0, 40), lastIndex },
    page: { rows: rows.slice(40), lastIndex },
  };
}

export function agentInputFixture<
  REPO extends AggregateAgentRepo | ServiceAgentRepo,
>(repo: DurableObjectStub<REPO>, index: 'aggregateIndex' | 'serviceIndex') {
  return {
    read: () =>
      runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).get(),
        occurrences: readPendingAgentOccurrences(db),
        initialization: db.select().from(schema.initializationState).get(),
        rows: db.all(sql`SELECT * FROM __agent_view_agentReservation`),
        staged: db.select().from(schema.importResources).all(),
      })),
    rejectCheckpoint: () =>
      runInDurableObject(repo, ({ db }) =>
        db.run(sql`
      CREATE TRIGGER reject_checkpoint AFTER INSERT ON materializationHead
      WHEN NEW.${sql.identifier(index)} = 42 BEGIN SELECT RAISE(ABORT, 'checkpoint unavailable'); END
    `),
      ),
    restoreCheckpoint: () =>
      runInDurableObject(repo, ({ db }) =>
        db.run(sql`DROP TRIGGER reject_checkpoint`),
      ),
  };
}

export async function readMaterializationHead(repo: {
  getRepoTableRows(props: {
    tableName: string;
  }): Promise<IRpcEnvelope<IRepoTableData>>;
}) {
  const { result } = await repo.getRepoTableRows({
    tableName: 'materializationHead',
  });
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  return result.success.rows[0];
}
