import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { ImportedResourceCheckpointSchema } from '../resourceBranch/ImportedActorEnrollment.js';
import type { IResourceBranchCheckpoint } from '../resourceBranch/resourceBranch.js';

import { agentNodeFanoutDbConfig } from './agentNodeFanoutDbConfig.js';

/** The imported prefix has no selected history rows. Its immutable checkpoint precedes the first publication. */
export const initializeAgentCheckpoint = makeTx(
  'AgentVersionChain.initializeCheckpoint',
)(function* (tx: ITx, input: IResourceBranchCheckpoint, genesisHash: string) {
  const checkpoint = yield* Schema.decodeUnknownEffect(
    ImportedResourceCheckpointSchema,
  )(input).pipe(
    mapParseError({
      code: 'agent-initial-checkpoint-invalid',
      prefix: 'Invalid Agent checkpoint',
    }),
  );
  if (
    checkpoint.caughtUpThrough === 0 &&
    checkpoint.dispositionChainHash !== genesisHash
  ) {
    return yield* makeZerospinError('agent-initial-checkpoint-conflict');
  }
  const table = agentNodeFanoutDbConfig.schema.initialCheckpoint;
  const existing = tx.select().from(table).get();
  if (existing === undefined) {
    tx.insert(table)
      .values({ singletonId: 1, ...checkpoint })
      .run();
  } else if (
    existing.caughtUpThrough !== checkpoint.caughtUpThrough ||
    existing.dispositionChainHash !== checkpoint.dispositionChainHash
  ) {
    return yield* makeZerospinError('agent-initial-checkpoint-conflict');
  }
});
