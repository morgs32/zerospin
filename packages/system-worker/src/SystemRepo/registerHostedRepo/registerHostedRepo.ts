import type { IDb } from '@zerospin/core/drizzle/types';
import { RepoTypeSchema } from '@zerospin/core/system/RepoTypeSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';

import {
  findHostedOwnerSpec,
  hasHostedPin,
  HostedReleaseRequestSchema,
  readHostedPins,
} from '../hostedCatalog.js';
import { releaseRepoLayouts } from '../preflightRepoRegistrations.js';
import { registerRepo } from '../registerRepo/registerRepo.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export const registerHostedRepo = Effect.fn('SystemRepo.registerHostedRepo')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    kv: DurableObjectStorage['kv'];
    activate: () => Promise<void>;
    systemId: string;
    input: { scope: unknown; registration: unknown; versionId: unknown };
  }) {
    const { db, kv, activate, systemId, input } = props;
    const { scope, registration, versionId } =
      yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ...HostedReleaseRequestSchema.fields,
          registration: Schema.Struct({
            repoType: RepoTypeSchema.pick(Record.keys(releaseRepoLayouts)),
            repoName: Schema.NonEmptyString,
            tableNames: Schema.Array(Schema.String),
          }),
        }),
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'system-spec-invalid',
          prefix: 'Invalid hosted Repo registration',
        }),
      );
    const { release } = scope;
    const { repoType, repoName } = registration;
    const isAgent = 'agentName' in release;
    const aggregate = 'aggregateName' in release;
    if (
      !repoType.startsWith(aggregate ? 'Aggregate' : 'Service') ||
      repoType.includes('Agent') !== isAgent
    ) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    const { names } = releaseRepoLayouts[repoType];
    const key: Readonly<Record<string, unknown>> =
      yield* names.parseName(repoName);
    const ownerMatches = aggregate
      ? key.aggregateName === release.aggregateName &&
        (isAgent || key.aggregateVersion === release.aggregateVersion)
      : key.serviceName === release.serviceName &&
        (isAgent || key.serviceVersion === release.serviceVersion);
    if (
      key.systemId !== systemId ||
      !ownerMatches ||
      (isAgent && key.agentName !== release.agentName)
    ) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    yield* Effect.promise(activate);
    const hash = readCurrentSystemSpecHash(db);
    if (!hash) return yield* makeZerospinError('system-spec-not-accepted');
    const pins = readHostedPins(kv, hash);
    if (!hasHostedPin(scope, versionId, pins)) {
      const retained = yield* findHostedOwnerSpec(db, kv, scope, versionId);
      if (retained) {
        return yield* registerRepo({
          db,
          systemSpecHash: retained.hash,
          registration,
        });
      }
      return yield* makeZerospinError(
        isAgent ? 'agent-node-deployment-pending' : 'system-spec-not-accepted',
      );
    }
    return yield* registerRepo({ db, systemSpecHash: hash, registration });
  },
);
