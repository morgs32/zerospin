import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serviceAgentVersionChainNameUtils } from '../../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import { isAgentWakePaused } from '../hostedAgentWakeGate.js';
import {
  hasHostedPin,
  HostedReleaseRequestSchema,
  isRemovedHostedAgent,
  readHostedPins,
} from '../hostedCatalog.js';
import { isPendingHostedAgentInstallation } from '../hostedDeployment/hostedDeployment.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

const requestSchema = Schema.Struct({
  ...HostedReleaseRequestSchema.fields,
  repoName: Schema.NonEmptyString,
});

/** A replaced Agent can only park or dismiss a native wake on a previously registered history. */
export const checkServiceAgentHistoryAlarm = Effect.fn(
  'SystemRepo.checkServiceAgentHistoryAlarm',
)(function* (
  db: IDb<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  systemId: string,
  request: unknown,
) {
  const { scope, repoName, versionId } = yield* Schema.decodeUnknownEffect(
    requestSchema,
  )(request, { onExcessProperty: 'error' });
  const { release } = scope;
  const key = yield* serviceAgentVersionChainNameUtils.parseName(repoName);
  if (
    !('serviceName' in release) ||
    !('agentName' in release) ||
    key.systemId !== systemId ||
    key.serviceName !== release.serviceName ||
    key.agentName !== release.agentName ||
    key.agentVersion === release.agentVersion
  )
    return yield* makeZerospinError('system-spec-not-accepted');
  const repos = systemRepoDbConfig.schema.repos;
  const registered = db
    .select({ name: repos.repoName })
    .from(repos)
    .where(
      and(
        eq(repos.repoType, 'ServiceAgentVersionChain'),
        eq(repos.repoName, repoName),
      ),
    )
    .get();
  if (!registered) return yield* makeZerospinError('system-spec-not-accepted');
  const hash = readCurrentSystemSpecHash(db);
  if (!hash) return yield* makeZerospinError('system-spec-not-accepted');
  const pins = readHostedPins(kv, hash);
  if (
    hasHostedPin(scope, versionId, pins) ||
    isRemovedHostedAgent(kv, scope, versionId, pins)
  )
    return isAgentWakePaused(kv, release)
      ? ('pending' as const)
      : ('retired' as const);
  if (isPendingHostedAgentInstallation(kv, scope, versionId))
    return 'pending' as const;
  return yield* makeZerospinError('system-spec-not-accepted');
});
