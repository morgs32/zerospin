import type { IAggregateAgentRelease } from '@zerospin/core/agent/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import type { IExpectedAgentInstallation } from '@zerospin/system-worker/agentRepo/agentRuntimeTypes';
import { aggregateAgentRepoDbConfig } from '@zerospin/system-worker/AggregateAgentRepo/aggregateAgentRepoDbConfig';
import { advanceDispositionChainHash } from '@zerospin/system-worker/aggregateDispositionChainHash/aggregateDispositionChainHash';
import { EvaluatedAggregateCommandSchema } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
import type { IWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';
import { and, asc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { allocateAgentPushIndex } from './allocateAgentPushIndex.js';
import { makeAgentRuntime, type IAgentStorage } from './makeAgentRuntime.js';

type ISource = Readonly<{ agentVersion: number; aggregateVersion: number }>;
type IDelivery =
  typeof aggregateAgentRepoDbConfig.tables.commandDeliveryOutbox.codec.Type;
const { schema, tables } = aggregateAgentRepoDbConfig;

/** Adapt the existing Aggregate checkpoint, page and frozen delivery formats. */
export function makeAggregateAgentRuntime<E, R>(props: {
  db: IDb;
  installation: IExpectedAgentInstallation;
  agentRelease: IAggregateAgentRelease | undefined;
  checkInstallation(
    installation: IExpectedAgentInstallation,
  ): Effect.Effect<void | number, unknown>;
  wakeRegistry: IWakeRegistry;
  readPage(
    cursor: IResourceBranchCursor | null,
  ): Effect.Effect<IResourceBranchPage, E, R>;
  enroll(checkpoint: IResourceBranchCheckpoint): Effect.Effect<void, E, R>;
  activateAgentVersion(agentVersion: number): Effect.Effect<void, E, R>;
  admit(delivery: IDelivery): Effect.Effect<void, E, R>;
}) {
  const admit = props.admit.bind(props);
  const {
    db,
    agentRelease,
    wakeRegistry,
    readPage,
    enroll,
    installation,
    checkInstallation,
    activateAgentVersion,
  } = props;
  const source =
    agentRelease === undefined
      ? undefined
      : {
          agentVersion: agentRelease.agentVersion,
          aggregateVersion: agentRelease.aggregateVersion,
        };
  const storage: IAgentStorage<ISource, R> = {
    readHead: (connection = db) => {
      const rows = connection.select().from(schema.materializationHead).all();
      if (rows.length > 1) {
        throw makeZerospinError('agent-node-checkpoint-ambiguous');
      }
      const row = rows[0];
      return row === undefined
        ? undefined
        : {
            source: {
              agentVersion: row.agentVersion,
              aggregateVersion: row.aggregateVersion,
            },
            index: row.aggregateIndex,
            dispositionChainHash: row.dispositionChainHash,
          };
    },
    discardInstallation(tx) {
      tx.delete(schema.materializationHead).run();
      tx.delete(schema.commandDeliveryOutbox).run();
    },
    hasPending: (connection = db) =>
      connection
        .select({ pushIndex: schema.commandDeliveryOutbox.pushIndex })
        .from(schema.commandDeliveryOutbox)
        .get() !== undefined,
    drain: Effect.fn(function* (agentVersion: number) {
      const through =
        db.select().from(schema.producerPosition).get()?.lastPushIndex ?? 0;
      for (;;) {
        const stored = db
          .select()
          .from(schema.commandDeliveryOutbox)
          .where(eq(schema.commandDeliveryOutbox.agentVersion, agentVersion))
          .orderBy(asc(schema.commandDeliveryOutbox.pushIndex))
          .get();
        if (stored === undefined || stored.pushIndex > through) return;
        const delivery = yield* tables.commandDeliveryOutbox.decodeRow(stored);
        yield* admit(delivery);
        db.delete(schema.commandDeliveryOutbox)
          .where(
            and(
              eq(schema.commandDeliveryOutbox.pushIndex, delivery.pushIndex),
              eq(schema.commandDeliveryOutbox.agentVersion, agentVersion),
            ),
          )
          .run();
      }
    }),
    enqueue: Effect.fn(function* (tx, binding, input) {
      const pushIndex = allocateAgentPushIndex(tx);
      const encoded = yield* tables.commandDeliveryOutbox.encodeRow({
        ...input,
        pushIndex,
        aggregateVersion: binding.aggregateVersion,
      });
      tx.insert(schema.commandDeliveryOutbox).values(encoded).run();
      return pushIndex;
    }),
    decodePage: input =>
      Schema.decodeUnknownEffect(
        Schema.Struct({
          rows: Schema.Array(Schema.toType(EvaluatedAggregateCommandSchema)),
          lastIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        }),
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'agent-node-page-invalid',
          prefix: 'Invalid evaluated Aggregate command page',
        }),
        Effect.map(page => ({
          ...page,
          rows: page.rows.map(row => ({
            ...row,
            index: row.aggregateIndex,
            nextHash: (previousDispositionChainHash: string) =>
              advanceDispositionChainHash({
                previousDispositionChainHash,
                aggregateIndex: row.aggregateIndex,
                commandId: row.id,
                outcome: row.outcome,
              }),
          })),
        })),
      ),
  };
  return makeAgentRuntime({
    installation,
    db,
    agentRelease,
    wakeRegistry,
    readPage,
    enroll,
    checkInstallation,
    activateAgentVersion,
    source,
    storage,
  });
}
