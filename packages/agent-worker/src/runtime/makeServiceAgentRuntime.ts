import type { IServiceAgentRelease } from '@zerospin/core/agent/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { serviceAgentRepoDbConfig } from '@zerospin/system-worker/ServiceAgentRepo/serviceAgentRepoDbConfig';
import { advanceDispositionChainHash } from '@zerospin/system-worker/serviceDispositionChainHash/serviceDispositionChainHash';
import { EvaluatedServiceCommandSchema } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import { and, asc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { allocateAgentPushIndex } from './allocateAgentPushIndex.js';
import {
  makeAgentRuntime,
  type IAgentRuntimeProps,
  type IAgentStorage,
} from './makeAgentRuntime.js';

type ISource = Readonly<{ agentVersion: number; serviceVersion: number }>;
type IDelivery =
  typeof serviceAgentRepoDbConfig.tables.commandDeliveryOutbox.codec.Type;
const { schema, tables } = serviceAgentRepoDbConfig;

/** Adapt the existing Service checkpoint, page and frozen delivery formats. */
export function makeServiceAgentRuntime<E, R>(
  props: IAgentRuntimeProps<E, R> & {
    agentRelease: IServiceAgentRelease | undefined;
    admit(delivery: IDelivery): Effect.Effect<void, E, R>;
  },
) {
  const { admit, ...runtime } = props;
  const { db, agentRelease } = runtime;
  const source =
    agentRelease === undefined
      ? undefined
      : {
          agentVersion: agentRelease.agentVersion,
          serviceVersion: agentRelease.serviceVersion,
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
              serviceVersion: row.serviceVersion,
            },
            index: row.serviceIndex,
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
        serviceVersion: binding.serviceVersion,
      });
      tx.insert(schema.commandDeliveryOutbox).values(encoded).run();
      return pushIndex;
    }),
    decodePage: input =>
      Schema.decodeUnknownEffect(
        Schema.Struct({
          rows: Schema.Array(Schema.toType(EvaluatedServiceCommandSchema)),
          lastIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        }),
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'agent-node-page-invalid',
          prefix: 'Invalid evaluated Service command page',
        }),
        Effect.map(page => ({
          ...page,
          rows: page.rows.map(row => ({
            ...row,
            index: row.serviceIndex,
            nextHash: (previousDispositionChainHash: string) =>
              advanceDispositionChainHash({
                previousDispositionChainHash,
                serviceIndex: row.serviceIndex,
                commandId: row.id,
                outcome: row.outcome,
              }),
          })),
        })),
      ),
  };
  return makeAgentRuntime({ ...runtime, source, storage });
}
