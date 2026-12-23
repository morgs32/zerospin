import type { IAggregateAgentRelease } from '@zerospin/core/agent/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { aggregateAgentRepoDbConfig } from '@zerospin/system-worker/AggregateAgentRepo/aggregateAgentRepoDbConfig';
import { advanceDispositionChainHash } from '@zerospin/system-worker/aggregateDispositionChainHash/aggregateDispositionChainHash';
import { EvaluatedAggregateCommandSchema } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { allocateAgentPushIndex } from './allocateAgentPushIndex.js';
import {
  makeAgentRuntime,
  type IAgentRuntimeProps,
  type IAgentStorage,
} from './makeAgentRuntime.js';

type ISource = Readonly<{ agentVersion: number; aggregateVersion: number }>;
type IDelivery =
  typeof aggregateAgentRepoDbConfig.tables.commandDeliveryOutbox.codec.Type;
const { schema, tables } = aggregateAgentRepoDbConfig;

/** Adapt the existing Aggregate checkpoint, page and frozen delivery formats. */
export function makeAggregateAgentRuntime<E, R>(
  props: IAgentRuntimeProps<E, R, IDelivery> & {
    agentRelease: IAggregateAgentRelease | undefined;
  },
) {
  const { db, agentRelease } = props;
  const source =
    agentRelease === undefined
      ? undefined
      : {
          agentVersion: agentRelease.agentVersion,
          aggregateVersion: agentRelease.aggregateVersion,
        };
  const storage: IAgentStorage<ISource, IDelivery> = {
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
    outbox: schema.commandDeliveryOutbox,
    decodeDelivery: row => tables.commandDeliveryOutbox.decodeRow(row),
    enqueue: Effect.fn(function* (props) {
      const { tx, source, input } = props;
      const pushIndex = allocateAgentPushIndex(tx);
      const encoded = yield* tables.commandDeliveryOutbox.encodeRow({
        ...input,
        pushIndex,
        aggregateVersion: source.aggregateVersion,
      });
      tx.insert(schema.commandDeliveryOutbox).values(encoded).run();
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
  return makeAgentRuntime({ ...props, source, storage });
}
