import type {
  AggregateAgentRepo,
  ServiceAgentRepo,
} from '@zerospin/agent-worker/AgentRepos';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IRpcEnvelope } from '@zerospin/logger';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

import type { IFanoutDelivery } from '../src/makeFanoutQueue/makeFanoutQueue.ts';

import { readPendingAgentOccurrences } from './readPendingAgentOccurrences.ts';

// Capture only failures reported after this attempt's barrier. An alarm
// finishes independently of the background operation it starts.
export function observeAgentRecoveryErrors() {
  const log = vi.spyOn(console, 'error');
  const before = log.mock.calls.length;
  return () =>
    log.mock.calls
      .slice(before)
      .map(([summary]) => summary)
      .join('\n');
}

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
    // Pause after the candidate was read, before acquiring the alarm scheduling
    // permit. A live owner command can now win the race to commit.
    async pauseEnqueue() {
      const gate = 'agent-test/before-enqueue';
      await env.BUCKET.put(gate, 'armed');
      await runInDurableObject(repo, ({ wakeRegistry }) => {
        const commit = wakeRegistry.commitWithRecovery;
        vi.spyOn(wakeRegistry, 'commitWithRecovery').mockImplementationOnce(
          transaction =>
            Effect.promise(async () => {
              await env.BUCKET.put(gate, 'selected');
              while (await env.BUCKET.head(gate)) await scheduler.wait(20);
            }).pipe(Effect.andThen(commit(transaction))),
        );
      });
      return {
        phase: async () => (await env.BUCKET.get(gate))?.text(),
        resume: () => env.BUCKET.delete(gate),
      };
    },
    rejectDelivery: () =>
      runInDurableObject(repo, ({ db }) =>
        db.run(
          sql`CREATE TRIGGER reject_delivery AFTER INSERT ON commandDeliveryOutbox BEGIN SELECT RAISE(ABORT, 'commit failed'); END`,
        ),
      ),
    restoreDelivery: () =>
      runInDurableObject(repo, ({ db }) =>
        db.run(sql`DROP TRIGGER reject_delivery`),
      ),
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
