import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { mapValues, pick } from 'es-toolkit';

import { compileSqliteTableDefinition } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import { makeDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';
import type { IDb, ITx } from '../drizzle/types.ts';
import type { IEncodedResourceShape, IRef } from '../models/types.ts';

import type { IAgentRelease } from './AgentReleaseSchema.ts';
import { pendingAgentWakesDbConfig } from './pendingAgentWakesDbConfig.ts';

const wakes = pendingAgentWakesDbConfig.schema.pendingAgentWakes;
type IPendingWake =
  typeof pendingAgentWakesDbConfig.tables.pendingAgentWakes.codec.Type;
export class AgentWakeDeadlineError extends Error {
  constructor(ruleName: string, resourceId: string, cause: unknown) {
    super(
      `Invalid wake deadline for ${ruleName} on ${resourceId}: ${String(cause)}`,
      { cause },
    );
  }
}

/** The projected rows and their derived deadlines advance in one transaction. */
export function makeAgentViewMaterialization(agent: IAgentRelease) {
  const physicalTableNames = mapValues(
    agent.projections,
    model => `__agent_view_${model.modelName}`,
  );
  const config = makeDbConfig({
    tables: mapValues(agent.projections, model => model.table),
    physicalTableNames,
  });
  const definitions = Object.values(config.schema).map(table =>
    compileSqliteTableDefinition(table, { foreignKeys: false }),
  );
  function insertResource(tx: ITx, resource: IEncodedResourceShape) {
    const projection = agent.projections[resource.modelName];
    const table = config.schema[resource.modelName];
    if (
      !projection ||
      !table ||
      projection.model.version !== resource.version
    ) {
      throw new Error('Agent projection requires the registered model version');
    }
    tx.insert(table)
      .values(pick(resource, Object.keys(projection.table.shape)))
      .run();
  }

  function confirmedDeadlines(tx: ITx) {
    const deadlines = new Map<string, Map<string, number>>();
    mapValues(agent.commandSchedules, (schedule, name) => {
      const table = config.schema[schedule.model.modelName]!;
      const byResource = new Map<string, number>();
      for (const row of tx.select().from(table).all()) {
        const resourceId = String(row.id);
        try {
          const at = schedule.dueAt(row);
          if (at !== null) byResource.set(resourceId, at);
        } catch (cause) {
          throw new AgentWakeDeadlineError(String(name), resourceId, cause);
        }
      }
      deadlines.set(String(name), byResource);
    });
    return deadlines;
  }

  /*
   * A deadline identifies an occurrence within one rule and resource.
   * A consumed occurrence still has a calculated deadline but no pending row.
   *
   * 1. Cancel deadlines that disappeared.
   * 2. Schedule new or changed occurrences.
   */
  function reconcileDeadlines(
    tx: ITx,
    previous: ReturnType<typeof confirmedDeadlines>,
  ) {
    for (const [ruleName, byResource] of confirmedDeadlines(tx)) {
      const before = previous.get(ruleName);

      // 1 — A removed row and a deadline that became null both cancel the wake.
      if (before !== undefined) {
        for (const resourceId of before.keys()) {
          if (!byResource.has(resourceId)) {
            tx.delete(wakes)
              .where(
                and(
                  eq(wakes.ruleName, ruleName),
                  eq(wakes.resourceId, resourceId),
                ),
              )
              .run();
          }
        }
      }

      // 2 — Comparing against pending rows would rearm a consumed occurrence.
      for (const [resourceId, at] of byResource) {
        if (before?.get(resourceId) !== at) {
          tx.insert(wakes)
            .values({ ruleName, resourceId, at })
            .onConflictDoUpdate({
              target: [wakes.ruleName, wakes.resourceId],
              set: { at },
            })
            .run();
        }
      }
    }
  }

  function install(tx: ITx, resources: readonly IEncodedResourceShape[]) {
    for (const table of definitions) {
      tx.run(sql.raw(table.createTable));
      for (const index of table.indexes) tx.run(sql.raw(index.sql));
    }
    for (const resource of resources) insertResource(tx, resource);
    reconcileDeadlines(tx, new Map());
  }

  // Compare complete before and after states so a swap cannot rearm a consumed occurrence.
  function applyDelta(
    tx: ITx,
    delta: {
      upserted: readonly IEncodedResourceShape[];
      deleted: readonly IRef[];
    },
  ) {
    // An empty delta can advance the head without affecting the schedule.
    if (delta.upserted.length === 0 && delta.deleted.length === 0) return;
    const previous = confirmedDeadlines(tx);

    for (const ref of [...delta.deleted, ...delta.upserted]) {
      const table = config.schema[ref.modelName];
      if (table === undefined) {
        throw new Error('Agent delta contains an undeclared model');
      }
      tx.delete(table).where(eq(table.id!, ref.id)).run();
    }
    for (const next of delta.upserted) insertResource(tx, next);

    reconcileDeadlines(tx, previous);
  }

  function dueCommands(db: IDb, now: number) {
    return db
      .select()
      .from(wakes)
      .where(lte(wakes.at, now))
      .orderBy(asc(wakes.at), asc(wakes.ruleName), asc(wakes.resourceId))
      .all();
  }

  // Consumption shares the caller's transaction with the frozen delivery.
  function consumeScheduledCommand(tx: ITx, scheduled: IPendingWake) {
    const { ruleName, resourceId, at } = scheduled;
    const schedule = agent.commandSchedules[ruleName];
    if (!schedule) {
      throw new Error('Pending occurrence has no installed schedule');
    }
    const consumed = tx
      .delete(wakes)
      .where(
        and(
          eq(wakes.ruleName, ruleName),
          eq(wakes.resourceId, resourceId),
          eq(wakes.at, at),
        ),
      )
      .returning({ at: wakes.at })
      .get();
    if (!consumed) return;
    return {
      commandName: ruleName,
      contractVersion: schedule.contract.version,
      payload: { resourceId, dueAt: at },
    };
  }
  return {
    definitions,
    install,
    applyDelta,
    dueCommands,
    consumeScheduledCommand,
  };
}
