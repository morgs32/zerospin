import type { IDb } from '@zerospin/core/drizzle/types';
import type { aggregateChainDbConfig } from '@zerospin/system-worker/nativeAggregateSystem';

export const accountViewerNode = {
  nodeId: 'node_reader',
  aggregateVersion: 1,
  sessionName: 'reader',
  actorName: 'viewer',
  actorVersion: 1,
  claims: {
    aggregateId: 'acc_reader',
    identity: { userId: 'one' },
    claims: {},
    identityBindings: {},
    projection: {},
  },
};

export function readAdmission({
  db,
  schema,
}: {
  db: IDb<typeof aggregateChainDbConfig>;
  schema: typeof aggregateChainDbConfig.schema;
}) {
  return {
    progress: db.select().from(schema.commandProgress).get(),
    commands: db
      .select()
      .from(schema.commands)
      .orderBy(schema.commands.aggregateIndex)
      .all(),
    nodes: db.select().from(schema.nodeProducers).all(),
    scheduled: db.select().from(schema.scheduledCommandAdmissions).all(),
    recorded: db.select().from(schema.recordedCommandCheckpoints).all(),
  };
}
