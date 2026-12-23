import type { IServiceAgentRelease } from '@zerospin/core/agent/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { serviceAgentRepoDbConfig } from '@zerospin/system-worker/ServiceAgentRepo/serviceAgentRepoDbConfig';
import { advanceDispositionChainHash } from '@zerospin/system-worker/serviceDispositionChainHash/serviceDispositionChainHash';
import { EvaluatedServiceCommandSchema } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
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
  props: IAgentRuntimeProps<E, R, IDelivery> & {
    agentRelease: IServiceAgentRelease | undefined;
  },
) {
  const { db, agentRelease } = props;
  const source =
    agentRelease === undefined
      ? undefined
      : {
          agentVersion: agentRelease.agentVersion,
          serviceVersion: agentRelease.serviceVersion,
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
    outbox: schema.commandDeliveryOutbox,
    decodeDelivery: row => tables.commandDeliveryOutbox.decodeRow(row),
    enqueue: Effect.fn(function* (props) {
      const { tx, source, input } = props;
      const pushIndex = allocateAgentPushIndex(tx);
      const encoded = yield* tables.commandDeliveryOutbox.encodeRow({
        ...input,
        pushIndex,
        serviceVersion: source.serviceVersion,
      });
      tx.insert(schema.commandDeliveryOutbox).values(encoded).run();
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
  return makeAgentRuntime({ ...props, source, storage });
}
