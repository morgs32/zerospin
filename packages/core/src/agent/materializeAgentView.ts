import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, asc, eq, lte, ne, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues, pick } from 'es-toolkit';

import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import { boundOperationCodecs } from '../contracts/operationCodecs.ts';
import { prepareBoundReplayAppliedOperation } from '../contracts/prepareReplayAppliedOperation.ts';
import type { IEncodedOperation, IServiceCommand } from '../contracts/types.ts';
import { makeDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';
import type { IDb, ITx } from '../drizzle/types.ts';
import type { IEncodedResourceShape, IRef } from '../models/types.ts';

import type { IAgentRelease } from './AgentReleaseSchema.ts';
import {
  agentScheduleDbConfig,
  makeAggregateAgentCheckpointWriter,
  makeServiceAgentCheckpointWriter,
  type IAgentCheckpoint,
} from './agentScheduleDbConfig.ts';

const deadlines = agentScheduleDbConfig.schema.agentDeadlines;
const encodeDeadline = Schema.encodeSync(
  agentScheduleDbConfig.tables.agentDeadlines.codec,
);
const occurrence = {
  commandName: deadlines.commandName,
  resourceId: deadlines.resourceId,
  dueAt: deadlines.dueAt,
};

type IProjectedResource = Pick<
  IEncodedResourceShape,
  'modelName' | 'version' | 'id'
> &
  Record<string, unknown>;
type IModelOutput = Omit<IEncodedOperation, 'commandId'>;
type IAgentEvaluation = IAgentCheckpoint &
  Readonly<{
    origin?: Extract<IServiceCommand, { origin: string }>['origin'];
    outcome: ICommandOutcome;
    operations: readonly (
      | IModelOutput
      | { operationName: 'command' | 'external'; operationIndex: number }
    )[];
  }>;

export function makeAgentViewMaterialization(agent: IAgentRelease) {
  const writeHead =
    'aggregateVersion' in agent
      ? makeAggregateAgentCheckpointWriter(agent)
      : makeServiceAgentCheckpointWriter(agent);
  const config = makeDbConfig({
    tables: mapValues(agent.projections, model => model.table),
    physicalTableNames: mapValues(
      agent.projections,
      model => `__agent_view_${model.modelName}`,
    ),
  });
  const definitions = config.definition.provisioning;
  const schedules = Object.values(agent.commandSchedules);
  const projections = new Map(
    Object.values(agent.projections).map(
      projection =>
        [
          projection.modelName,
          {
            validate: Schema.decodeUnknownSync(
              Schema.toEncoded(projection.table.codec),
            ),
            model: projection.model,
            table: config.schema[projection.modelName]!,
            fields: Object.keys(projection.table.shape),
            schedules: schedules.filter(
              schedule => schedule.model === projection.model,
            ),
          },
        ] as const,
    ),
  );

  function reconcile(tx: ITx, modelName: string, resourceId: string) {
    const { table, schedules } = projections.get(modelName)!;
    const row = tx.select().from(table).where(eq(table.id!, resourceId)).get();
    for (const schedule of schedules) {
      const { commandName } = schedule.contract;
      const dueAt = row ? schedule.dueAt(row) : null;
      if (dueAt === null) {
        tx.delete(deadlines)
          .where(
            and(
              eq(deadlines.commandName, commandName),
              eq(deadlines.resourceId, resourceId),
            ),
          )
          .run();
      } else {
        // An equal deadline must preserve consumption, even if intermediate
        // operations in this command would have cancelled the occurrence.
        tx.insert(deadlines)
          .values(
            encodeDeadline({ commandName, resourceId, dueAt, consumed: false }),
          )
          .onConflictDoUpdate({
            target: [deadlines.commandName, deadlines.resourceId],
            set: { dueAt, consumed: false },
            setWhere: ne(deadlines.dueAt, dueAt),
          })
          .run();
      }
    }
  }

  function insertResource(tx: ITx, resource: IProjectedResource) {
    const projection = projections.get(resource.modelName);
    if (!projection) return;
    if (projection.model.version !== resource.version) {
      throw new Error('Agent projection requires the registered model version');
    }
    const row = projection.validate(pick(resource, projection.fields));
    tx.insert(projection.table).values(row).run();
    reconcile(tx, resource.modelName, resource.id);
  }

  /*
   * The durable Repo supplies the inclusive checkpoint from the last import page.
   * The in-memory harness has no owner subscription or checkpoint.
   */
  function install(
    tx: ITx,
    resources: Iterable<IProjectedResource>,
    checkpoint: IAgentCheckpoint | null,
  ) {
    for (const table of definitions) {
      tx.run(sql.raw(table.createTable));
      for (const index of table.indexes) tx.run(sql.raw(index.sql));
    }
    for (const resource of resources) insertResource(tx, resource);
    if (checkpoint) writeHead(tx, checkpoint);
  }

  function applyDelta(
    tx: ITx,
    delta: {
      upserted: readonly IEncodedResourceShape[];
      deleted: readonly IRef[];
    },
    checkpoint: IAgentCheckpoint | null,
  ) {
    for (const { modelName, id } of delta.deleted) {
      const { table } = projections.get(modelName)!;
      tx.delete(table).where(eq(table.id!, id)).run();
      reconcile(tx, modelName, id);
    }
    for (const resource of delta.upserted) {
      const { table } = projections.get(resource.modelName)!;
      tx.delete(table).where(eq(table.id!, resource.id)).run();
      insertResource(tx, resource);
    }
    if (checkpoint) writeHead(tx, checkpoint);
  }

  const applyProjectedOperation = Effect.fn('Agent.applyProjectedOperation')(
    function* (props: {
      tx: ITx;
      output: IModelOutput;
      finalizedAt: Date;
      preserveSourceTime: boolean;
    }) {
      const { tx, output, finalizedAt, preserveSourceTime } = props;
      const { modelName, resourceId } = output;
      const projection = projections.get(modelName);
      if (!projection) return false;
      const { model, table, fields, validate } = projection;
      const operation = yield* prepareBoundReplayAppliedOperation({
        model,
        operation: output,
        preserveSourceTime,
      });
      const matchesResourceId = eq(table.id!, resourceId);
      if (operation.operationName === 'delete') {
        const deleted = tx
          .delete(table)
          .where(matchesResourceId)
          .returning({ id: table.id! })
          .get();
        if (!deleted) {
          return yield* makeZerospinError('operation-row-not-found');
        }
        return true;
      }

      const attributes =
        operation.operationName === 'move'
          ? { [operation.body.property]: operation.body.nextId }
          : operation.body.attributes;
      const patch = yield* Schema.encodeUnknownEffect(
        boundOperationCodecs(operation).rowPatch,
      )(attributes).pipe(
        mapParseError({
          code: 'failed-to-encode-update-attributes',
          prefix: 'Invalid Agent projection attributes',
        }),
      );
      const row: Record<string, unknown> = {
        ...patch,
        updatedAt: finalizedAt,
        ...(operation.operationName === 'create'
          ? { id: resourceId, createdAt: finalizedAt }
          : {}),
        ...('sourceTime' in operation.body ? operation.body.sourceTime : {}),
      };
      const values = pick(row, fields);
      if (operation.operationName === 'create') {
        tx.insert(table).values(validate(values)).run();
        return true;
      }

      if (Object.keys(values).length === 0) return false;
      const changed = tx
        .update(table)
        .set(values)
        .where(matchesResourceId)
        .returning({ id: table.id! })
        .get();
      if (!changed) return yield* makeZerospinError('operation-row-not-found');
      return true;
    },
  );

  /*
   * Call after validating the installation and contiguous owner position in this transaction.
   * Apply operations in order, then compare each resource's final deadline once.
   * Advancing the checkpoint earlier could skip a failed evaluation on retry.
   */
  const applyEvaluatedCommand = Effect.fn('Agent.applyEvaluatedCommand')(
    function* (props: { tx: ITx; command: IAgentEvaluation }) {
      const { tx, command } = props;
      const { operations, outcome, origin } = command;
      // Agent Workers receive the published evaluation without its owner
      // executable. Only a Service selection imports Aggregate timestamps.
      const preserveSourceTime =
        'serviceVersion' in agent && origin === 'selection';
      const touched = new Map<string, Set<string>>();
      let previousIndex = -1;
      for (const output of operations) {
        if (
          outcome._tag !== 'Success' ||
          output.operationIndex <= previousIndex
        ) {
          return yield* makeZerospinError('projection-operation-invalid');
        }
        previousIndex = output.operationIndex;
        if (!('modelName' in output)) continue;
        const changed = yield* applyProjectedOperation({
          tx,
          output,
          finalizedAt: outcome.finalizedAt,
          preserveSourceTime,
        });
        if (!changed) continue;
        const ids = touched.get(output.modelName) ?? new Set<string>();
        ids.add(output.resourceId);
        touched.set(output.modelName, ids);
      }
      for (const [modelName, ids] of touched) {
        for (const id of ids) reconcile(tx, modelName, id);
      }
      writeHead(tx, command);
    },
  );

  function dueCommands(db: IDb, now: number) {
    return db
      .select(occurrence)
      .from(deadlines)
      .where(and(eq(deadlines.consumed, false), lte(deadlines.dueAt, now)))
      .orderBy(
        asc(deadlines.dueAt),
        asc(deadlines.commandName),
        asc(deadlines.resourceId),
      )
      .all();
  }

  // Consumption shares the caller's transaction with the frozen delivery.
  function consumeScheduledCommand(
    tx: ITx,
    scheduled: ReturnType<typeof dueCommands>[number],
  ) {
    const { commandName, resourceId, dueAt } = scheduled;
    const schedule = agent.commandSchedules[commandName];
    if (!schedule) {
      throw new Error('Pending occurrence has no installed schedule');
    }
    const consumed = tx
      .update(deadlines)
      .set({ consumed: true })
      .where(
        and(
          eq(deadlines.commandName, commandName),
          eq(deadlines.resourceId, resourceId),
          eq(deadlines.dueAt, dueAt),
          eq(deadlines.consumed, false),
        ),
      )
      .returning(occurrence)
      .get();
    if (!consumed) return;
    return {
      commandName,
      contractVersion: schedule.contract.version,
      payload: { resourceId, dueAt },
    };
  }

  return {
    definitions,
    install,
    applyDelta,
    applyEvaluatedCommand,
    dueCommands,
    consumeScheduledCommand,
  };
}
