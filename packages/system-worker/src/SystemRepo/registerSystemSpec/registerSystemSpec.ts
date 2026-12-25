import type { IDb } from '@zerospin/core/drizzle/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  OwnerReleaseIdentitySchema,
  ReviewedCatalogSchema,
  type IOwnerReleaseIdentity,
  type IReviewedCatalog,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { requestAgentImportAttempt } from './recordAgentInstallations.js';
import {
  prepareSystemSpecRegistration,
  registerSystemSpecTx,
} from './registerSystemSpecTx.js';

interface ISystemSpecAcceptance {
  kv: DurableObjectStorage['kv'];
  systemId: string;
  spec: ISystemSpec;
  ownerReleases: readonly IOwnerReleaseIdentity[];
  reviewed?: IReviewedCatalog | undefined;
}

/** Validate incoming declarations and pins before resolving any child. */
export const decodeSystemSpecRegistration = Effect.fn(
  'SystemRepo.decodeSystemSpecRegistration',
)(function* (props: Omit<ISystemSpecAcceptance, 'kv'>) {
  const {
    spec: incomingSpec,
    systemId,
    ownerReleases: incomingReleases,
    reviewed: review,
  } = props;
  // Recompute the hash from decoded facts. A supplied hash alone cannot
  // establish that this is the accepted declaration graph.
  const spec = yield* Schema.decodeUnknownEffect(SystemSpecSchema)(
    incomingSpec,
    {
      onExcessProperty: 'error',
    },
  ).pipe(
    mapParseError({
      code: 'system-spec-invalid',
      prefix: 'SystemRepo received an invalid SystemSpec',
    }),
  );
  const actualHash = yield* Effect.try({
    try: () => hashSystemSpec(spec),
    catch: () =>
      makeZerospinError({
        code: 'system-spec-invalid',
        message: 'SystemSpec contains non-JSON metadata',
      }),
  });
  if (actualHash !== spec.hash) {
    return yield* makeZerospinError({
      code: 'system-spec-hash-mismatch',
      message: 'The supplied SystemSpec hash does not match its content',
    });
  }

  // A pin identifies deployed code in one System. The portable content hash
  // does not identify the Worker executable.
  const ownerReleases = yield* Schema.decodeUnknownEffect(
    Schema.Array(OwnerReleaseIdentitySchema),
  )(incomingReleases, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'zerospin-owner-release-pins-invalid',
      prefix: 'SystemRepo received invalid owner Worker pins',
    }),
  );
  if (ownerReleases.some(pin => pin.systemId !== systemId)) {
    return yield* makeZerospinError({
      code: 'zerospin-owner-release-pins-invalid',
      message: 'An owner Worker pin belongs to a different System.',
    });
  }

  const reviewed = yield* Schema.decodeUnknownEffect(
    Schema.UndefinedOr(ReviewedCatalogSchema),
  )(review, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'zerospin-deployment-changed',
      prefix: 'Invalid deployment review',
    }),
  );
  return { systemId, spec, ownerReleases, reviewed };
});

/** Recheck the complete deployment snapshot under the catalog write guard. */
export const registerSystemSpec = makeFn('SystemRepo.registerSystemSpec')(
  function* (
    props: ISystemSpecAcceptance & {
      db: IDb<typeof systemRepoDbConfig>;
      commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
    },
  ) {
    const { db, kv, spec, commitWithRecovery } = props;
    const registration = yield* prepareSystemSpecRegistration(props);
    if (registration === null) {
      yield* Effect.sync(() =>
        db.transaction(() => requestAgentImportAttempt(kv, spec)),
      ).pipe(commitWithRecovery);
      return;
    }

    // Persist the current hash, Agent changes and pending owner initialization
    // together so a restart can finish activating the selected releases.
    yield* registerSystemSpecTx(db, kv, registration).pipe(commitWithRecovery);
  },
);
