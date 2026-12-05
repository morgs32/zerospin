import type { IRepoRegistration } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import { getTableName } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';

/** A warm Agent Node rechecks its bound executable on each wake and before draining commands. */
export function checkHostedAgentWake(
  repoType: IRepoRegistration['repoType'],
  repoName: string,
  schema: Readonly<Record<string, SQLiteTable>>,
) {
  const issuer = env.ZEROSPIN_HOSTED_REGISTRATION;
  if (!issuer) return Effect.void;
  return Effect.gen(function* () {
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
  });
}
