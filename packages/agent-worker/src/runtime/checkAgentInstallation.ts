import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import type { IExpectedAgentInstallation } from '@zerospin/system-worker/agentNodeRepo/agentNodeRuntimeTypes';
import { env } from 'cloudflare:workers';
import { getTableName } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

/** A warm Node rechecks its selection before activation, each wake and command delivery. */
export const checkAgentInstallation = Effect.fn(
  'AgentNodeRepo.checkAgentInstallation',
)(function* (props: {
  repoType: 'AggregateAgentNodeRepo' | 'ServiceAgentNodeRepo';
  repoName: string;
  schema: Readonly<Record<string, SQLiteTable>>;
  agentName: string;
  installation: IExpectedAgentInstallation;
  readSelections: () => Promise<
    readonly (IExpectedAgentInstallation & { agentName: string })[]
  >;
}) {
  const {
    repoType,
    repoName,
    schema,
    agentName,
    installation,
    readSelections,
  } = props;
  const issuer = env.ZEROSPIN_HOSTED_REGISTRATION;
  if (issuer) {
    const versionId = env.ZEROSPIN_VERSION_METADATA?.id;
    if (!versionId) throw new Error('Missing hosted Worker version');
    return yield* Effect.promise(() =>
      issuer.registerRepo(
        {
          repoType,
          repoName,
          tableNames: Object.values(schema).map(getTableName),
        },
        versionId,
      ),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  }
  if (!installation) return;
  const selections = yield* Effect.promise(readSelections);
  const selected = selections.find(
    selection => selection.agentName === agentName,
  );
  if (!selected) return installation.agentVersion;
  if (!isEqual(selected, { agentName, ...installation })) {
    return yield* makeZerospinError('agent-node-deployment-pending');
  }
});
