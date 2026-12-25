import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import * as Effect from 'effect/Effect';

import {
  openMemory,
  openTestDb,
} from '../../../../../tests/support/openTestDb.ts';
import { nodeDb, openReplica } from '../../nodeDb.ts';

import { draftSession, mailbox } from './draftSession.ts';

export const openDraftReplica = Effect.fn(function* (userId: string) {
  const definition = draftSession;
  const sessionId = 'sesn_author';
  const aggregateId = 'shared';
  const identity = {
    ...mailbox,
    apiUrl: 'https://mail.example',
    publishableKey: 'pub_mail',
    definitionHash: 'mail',
    aggregateId,
    claims: {
      aggregateId,
      identity: { userId },
      projection: { userId },
      claims: {},
      identityBindings: definition.identityBindings,
    },
  };
  const storage = yield* openTestDb({});
  const journal = nodeDb(storage.db.$client);
  const context = yield* Effect.context<never>();
  const openNode = Effect.gen(function* () {
    const view = yield* Effect.promise(() =>
      makeAggregateNodeOptimisticView({
        sessionDefinition: definition,
        openMemory,
        runSync: Effect.runSyncWith(context),
      }),
    );
    const node = new AggregateNode(
      journal,
      { identity, lock: makeAggregateSessionLock(definition) },
      view,
      definition,
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
    return node;
  });
  const node = yield* openNode;
  yield* Effect.promise(() => node.initializeConnectedStorage());
  yield* Effect.promise(() =>
    node.initializeBaseline({
      resources: [],
      aggregateIndex: 0,
      dispositionChainHash: '0'.repeat(64),
      resolvedThrough: 0,
    }),
  );
  const db = yield* openReplica(
    definition.models,
    aggregateSessionRepoDbConfig.tables,
  );
  const replica = { db, definition, sessionId } as const;
  const initial = yield* Effect.promise(() => node.snapshot());
  const installed = yield* installAggregateNodeView({
    ...replica,
    delivery: { ...initial, _tag: 'Snapshot', generation: 0 },
  });
  const initialized = yield* makeInitializedAggregateSession({
    sessionDefinition: definition,
    db,
    admitted: { ...identity, sessionId },
  });
  const { commands } = aggregateSessionRepoDbConfig.schema;
  const staged: IAggregateNodeCommand[] = [];
  const staging = {
    initialized,
    onCommandStaged: (command: IAggregateNodeCommand) => staged.push(command),
  };
  return {
    node,
    openNode,
    replica,
    installed,
    staging,
    staged,
    readCommands: () =>
      db.select().from(commands).orderBy(commands.sessionIndex).all(),
    readDrafts: () =>
      db.select().from(definition.models.draft.drizzleSchema).all(),
  };
});
