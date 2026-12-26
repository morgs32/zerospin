import type { IRepoRegistration, IRepoType } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import { getTableName } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';

import type { IExpectedAgentInstallation } from '../../agentRepo/agentRuntimeTypes.js';

/** Register a child Repo against its hosted installation or its accepted SystemSpec hash. */
export const registerRepoWithSystem = Effect.fn(
  'DORepo.registerRepoWithSystem',
)(function* (props: {
  repoType: Exclude<IRepoType, 'SystemRepo'>;
  name: string;
  schema: Readonly<Record<string, SQLiteTable>>;
  agentInstallation?: IExpectedAgentInstallation;
  systemSpecHash: string | undefined;
}) {
  const { repoType, name, schema, systemSpecHash } = props;
  const registration: IRepoRegistration = {
    repoType,
    repoName: name,
    tableNames: Object.values(schema).map(getTableName),
  };
  const installation = env.ZEROSPIN_HOSTED_REGISTRATION;
  if (installation) {
    const versionId = env.ZEROSPIN_VERSION_METADATA?.id;
    if (!versionId) throw new Error('Missing hosted Worker version');
    return yield* Effect.promise(() =>
      installation.registerRepo(registration, versionId),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  }
  if (!systemSpecHash) throw new Error('Missing accepted SystemSpec hash');
  const systemRepo: {
    registerRepo(props: {
      registration: IRepoRegistration;
      agentInstallation?: IExpectedAgentInstallation;
      systemSpecHash: string;
    }): Promise<IRpcEnvelope<number | void, IZerospinErrorJson>>;
  } = env.SYSTEM_REPO.getByName('system');
  return yield* Effect.promise(() =>
    systemRepo.registerRepo({
      systemSpecHash,
      registration,
      ...(props.agentInstallation === undefined
        ? {}
        : { agentInstallation: props.agentInstallation }),
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});
