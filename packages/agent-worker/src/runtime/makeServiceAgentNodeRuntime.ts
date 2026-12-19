import type { IServiceAgentRelease } from '@zerospin/core/agent/types';
import { AgentCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { IServiceRelease } from '@zerospin/core/service/types';
import { ServiceExposedCommandSchema } from '@zerospin/core/serviceSession/ServiceSessionWireSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import type {
  IAgentNodeSnapshot,
  IAgentNodeSubscriber,
  IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentNodeRepo/agentNodeRuntimeTypes';
import type { IWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import { serviceAgentNodeRepoDbConfig } from '@zerospin/system-worker/ServiceAgentNodeRepo/serviceAgentNodeRepoDbConfig';
import { and, asc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { allocateAgentPushIndex } from './allocateAgentPushIndex.js';
import {
  makeAgentNodeRuntime,
  type IAgentNodeStorage,
} from './makeAgentNodeRuntime.js';

type ISource = Readonly<{ agentVersion: number; serviceVersion: number }>;
type IDelivery =
  typeof serviceAgentNodeRepoDbConfig.tables.commandDeliveryOutbox.codec.Type;
const { schema, tables } = serviceAgentNodeRepoDbConfig;

/** Adapt the existing Service checkpoint, page and frozen delivery formats. */
export function makeServiceAgentNodeRuntime<E, R>(props: {
  db: IDb;
  installation: IExpectedAgentInstallation;
  agentRelease: IServiceAgentRelease | undefined;
  ownerRelease:
    | Pick<IServiceRelease, 'version' | 'contracts' | 'layer'>
    | undefined;
  checkInstallation(
    installation: IExpectedAgentInstallation,
  ): Effect.Effect<void | number, unknown>;
  wakeRegistry: IWakeRegistry;
  captureSnapshot(): Effect.Effect<
    Extract<IAgentNodeSnapshot, { serviceVersion: number }>,
    E,
    R
  >;
  readPublishedOwnerIndex(): Effect.Effect<number, E, R>;
  nodeFanoutSubscriber(): IAgentNodeSubscriber;
  activateAgentVersion(agentVersion: number): Effect.Effect<void, E, R>;
  admit(delivery: IDelivery): Effect.Effect<void, E, R>;
}) {
  const admit = props.admit.bind(props);
  const captureSnapshot = props.captureSnapshot.bind(props);
  const readPublishedOwnerIndex = props.readPublishedOwnerIndex.bind(props);
  const nodeFanoutSubscriber = props.nodeFanoutSubscriber.bind(props);
  const { db, agentRelease, ownerRelease, wakeRegistry } = props;
  const source =
    agentRelease === undefined || ownerRelease === undefined
      ? undefined
      : {
          agentVersion: agentRelease.agentVersion,
          serviceVersion: ownerRelease.version,
        };
  const storage: IAgentNodeStorage<ISource, R> = {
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
    writeHead: (tx, head) => {
      tx.delete(schema.materializationHead).run();
      tx.insert(schema.materializationHead)
        .values({
          ...head.source,
          serviceIndex: head.index,
          dispositionChainHash: head.dispositionChainHash,
        })
        .run();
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
          rows: Schema.Array(
            Schema.toType(
              ServiceExposedCommandSchema.mapFields(fields => ({
                ...fields,
                pushIndex: Schema.optionalKey(
                  AgentCommandSchema.fields.pushIndex,
                ),
              })),
            ),
          ),
          lastIndex: Schema.Number.check(
            Schema.isInt(),
            Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
          ),
        }),
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'agent-node-page-invalid',
          prefix: 'Invalid Agent selected page',
        }),
        Effect.map(page => ({
          ...page,
          rows: page.rows.map(row => ({
            ...row,
            index: row.serviceIndex,
            dispositionChainHash: row.dispositionChainHash,
            delta: row.delta,
          })),
        })),
      ),
  };
  return makeAgentNodeRuntime({
    installation: props.installation,
    ownerRelease,
    db,
    agentRelease,
    wakeRegistry,
    readPublishedOwnerIndex,
    nodeFanoutSubscriber,
    checkInstallation: props.checkInstallation,
    activateAgentVersion: props.activateAgentVersion,
    source,
    storage,
    captureSnapshot: () =>
      captureSnapshot().pipe(
        Effect.map(snapshot => ({
          source: {
            agentVersion: snapshot.agentVersion,
            serviceVersion: snapshot.serviceVersion,
          },
          index: snapshot.serviceIndex,
          dispositionChainHash: snapshot.dispositionChainHash,
          resources: snapshot.resources,
        })),
      ),
  });
}
