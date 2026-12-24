import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { aggregateVersionChainDbConfig } from '../AggregateVersionChain/aggregateVersionChainDbConfig.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { ImportedResourceCheckpointSchema } from '../resourceBranch/ImportedActorEnrollment.js';
import type { serviceVersionChainDbConfig } from '../ServiceVersionChain/serviceVersionChainDbConfig.js';

export const AgentSubscription = Schema.Struct({
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
});
export const AggregateAgentProjectionKeySchema = Schema.Struct({
  ...AgentSubscription.fields,
  systemId: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
});
export const ServiceAgentProjectionKeySchema = Schema.Struct({
  ...AgentSubscription.fields,
  systemId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
});
export const ImportedAgentEnrollment = Schema.Struct({
  ...AgentSubscription.fields,
  checkpoint: ImportedResourceCheckpointSchema,
});
export const retiredAgentSubscriptions = makeTable({
  name: 'retiredAgentSubscriptions',
  shape: { agentName: primitives.text(), agentVersion: primitives.integer() },
  indexes: [
    {
      name: 'retired_agent_subscription_identity',
      columns: ['agentName', 'agentVersion'],
      unique: true,
    },
  ],
});

type IAgentSubscription = typeof AgentSubscription.Type;
type IRetirements =
  typeof aggregateVersionChainDbConfig.schema.retiredAgentSubscriptions;
type ISubscribers =
  | typeof aggregateVersionChainDbConfig.schema.agentVersionChainFanoutSubscribers
  | typeof serviceVersionChainDbConfig.schema.agentVersionRepoFanoutSubscribers;

function matches(
  table: IRetirements | ISubscribers,
  { agentName, agentVersion }: IAgentSubscription,
) {
  return and(
    eq(table.agentName, agentName),
    eq(table.agentVersion, agentVersion),
  );
}

/*
 * SystemRepo can retire a subscription while an enrollment RPC is in flight.
 * Record the retired version and delete its cursor in the same transaction
 * so a late import cannot start delivery to a replaced Agent.
 */
export const retireAgentSubscription = Effect.fn('retireAgentSubscription')(
  function* (
    db: IDb,
    retirements: IRetirements,
    subscribers: ISubscribers,
    input: IAgentSubscription,
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'],
  ) {
    const agent = yield* Schema.decodeUnknownEffect(AgentSubscription)(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'repo-key-encode-failed',
        prefix: 'Invalid Agent subscription',
      }),
    );
    yield* Effect.sync(() =>
      db.transaction(tx => {
        tx.insert(retirements).values(agent).onConflictDoNothing().run();
        tx.delete(subscribers).where(matches(subscribers, agent)).run();
      }),
    ).pipe(commitWithRecovery);
  },
);

/** A repeated import can neither recreate a retired enrollment nor move its committed cursor. */
export const enrollAgentFromImportedCheckpoint = Effect.fn(
  'enrollAgentFromImportedCheckpoint',
)(function* (props: {
  db: IDb;
  retirements: IRetirements;
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  enrollment: typeof ImportedAgentEnrollment.Type;
  insert: (tx: ITx, agent: IAgentSubscription, index: number) => void;
}) {
  const { checkpoint, ...agent } = yield* Schema.decodeUnknownEffect(
    ImportedAgentEnrollment,
  )(props.enrollment, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'fanout-subscriber-index-invalid',
      prefix: 'Invalid Agent enrollment',
    }),
  );
  const retired = yield* Effect.sync(() =>
    props.db.transaction(tx => {
      if (
        tx
          .select()
          .from(props.retirements)
          .where(matches(props.retirements, agent))
          .get()
      ) {
        return true;
      }
      props.insert(tx, agent, checkpoint.caughtUpThrough);
      return false;
    }),
  ).pipe(props.commitWithRecovery);
  if (retired) {
    return yield* makeZerospinError({
      code: 'fanout-subscriber-unavailable',
      message: 'Agent projection subscription has permanently retired',
    });
  }
});
