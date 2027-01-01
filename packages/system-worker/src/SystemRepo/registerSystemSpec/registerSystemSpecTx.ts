import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  getOwnerReleaseBindingName,
  matchesReviewedCatalog,
  type IOwnerReleaseIdentity,
  type IReviewedCatalog,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { checkExecutableReleaseDependencies } from '../retireRelease/readExecutableReleaseDependencies.js';
import {
  clearOwnerStartupCheckpoints,
  pendingOwnerInitializationConflict,
  recordSelectionReadiness,
} from '../selectionReadiness.js';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
  type IOwnerInitialization,
} from '../systemRepoDbConfig.js';

import {
  findAuthoredNameConflict,
  reserveAuthoredNames,
} from './authoredNameReservations.js';
import { checkAgentSelections } from './checkAgentSelections.js';
import { checkSystemSpecCompatibility } from './checkSystemSpecCompatibility.js';
import { readAcceptedSystemSpecs } from './readAcceptedSystemSpecs.js';
import {
  recordAgentInstallations,
  requestAgentImportAttempt,
} from './recordAgentInstallations.js';
import { recordAgentRetirements } from './recordAgentRetirements.js';

/** Compare all immutable facts before retaining one complete accepted SystemSpec. */
export const prepareSystemSpecRegistration = Effect.fn(
  'SystemRepo.prepareSystemSpecRegistration',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig> | undefined;
  kv: SyncKvStorage;
  spec: ISystemSpec;
  systemId: string;
  ownerReleases: readonly IOwnerReleaseIdentity[];
  reviewed?: IReviewedCatalog | undefined;
}) {
  const { db, kv, systemId, spec, ownerReleases, reviewed } = props;
  const nameConflict = findAuthoredNameConflict(kv, spec);
  if (nameConflict) return yield* nameConflict;
  // A fresh deferred bootstrap has no physical catalog to query yet.
  const { retained, acceptedPins } = db
    ? yield* readAcceptedSystemSpecs(db)
    : { retained: [], acceptedPins: new Map<string, IOwnerReleaseIdentity>() };
  const currentHash = db ? readCurrentSystemSpecHash(db) : undefined;
  const pendingConflict = pendingOwnerInitializationConflict(kv, currentHash);
  if (pendingConflict) return yield* pendingConflict;
  if (
    reviewed &&
    !matchesReviewedCatalog({
      reviewed,
      systemId,
      incumbentSystemSpec: currentHash ? { hash: currentHash } : null,
      acceptedOwnerReleases: [...acceptedPins.values()],
    })
  ) {
    return yield* makeZerospinError({
      code: 'zerospin-deployment-changed',
      message:
        'The System identity, current SystemSpec or accepted owner pins changed before catalog registration.',
    });
  }
  const alreadyAccepted = retained.some(
    snapshot => snapshot.hash === spec.hash,
  );
  const incomingPins = new Set<string>();
  for (const pin of ownerReleases) {
    const bindingName = getOwnerReleaseBindingName(pin.release);
    const accepted = acceptedPins.get(bindingName);
    const release = pin.release;
    const declared =
      'aggregateName' in release
        ? spec.aggregates[release.aggregateName]?.releases[
            release.aggregateVersion
          ]
        : spec.services[release.serviceName]?.releases[release.serviceVersion];
    if (
      incomingPins.has(bindingName) ||
      (accepted === undefined
        ? alreadyAccepted ||
          pin.specHash !== spec.hash ||
          declared === undefined
        : !isEqual(accepted, pin))
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-owner-release-pin-conflict',
        message:
          'Cannot accept owner Worker version ' +
          pin.versionId +
          ' for ' +
          JSON.stringify(pin.release) +
          (accepted
            ? '. Accepted version is ' + accepted.versionId + '.'
            : '.'),
      });
    }
    incomingPins.add(bindingName);
  }
  yield* checkExecutableReleaseDependencies({ spec, retained, kv });
  const previous = yield* checkAgentSelections(spec, retained, currentHash);
  if (currentHash === spec.hash) return null;
  let row:
    | typeof systemRepoDbConfig.schema.acceptedSystemSpecs.$inferInsert
    | undefined;
  if (!alreadyAccepted) {
    yield* checkSystemSpecCompatibility(spec, retained);
    row = yield* systemRepoDbConfig.tables.acceptedSystemSpecs
      .encodeRow({
        hash: spec.hash,
        spec,
        ownerReleases,
      })
      .pipe(
        mapParseError({
          code: 'system-spec-invalid',
          prefix: 'SystemSpec cannot be stored',
        }),
      );
  }
  return { previous, row, spec };
});

export const writeSystemSpecRegistration = Effect.fn(
  'SystemRepo.writeSystemSpecRegistration',
)(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  {
    previous,
    row,
    spec,
  }: NonNullable<
    Effect.Success<ReturnType<typeof prepareSystemSpecRegistration>>
  >,
) {
  const nameConflict = findAuthoredNameConflict(kv, spec);
  if (nameConflict) return yield* nameConflict;
  reserveAuthoredNames(kv, spec);
  if (row) {
    tx.insert(systemRepoDbConfig.schema.acceptedSystemSpecs).values(row).run();
  }
  recordAgentInstallations(tx, kv, previous, spec);
  if (previous) recordAgentRetirements(tx, kv, previous, spec);
  const current = systemRepoDbConfig.schema.currentSystemSpec;
  tx.insert(current)
    .values({ singletonId: 1, currentSystemSpecHash: spec.hash })
    .onConflictDoUpdate({
      target: current.singletonId,
      set: {
        currentSystemSpecHash: spec.hash,
      },
    })
    .run();
});

export const registerSystemSpecTx = makeTx('SystemRepo.registerSystemSpecTx')(
  function* (
    ...[tx, kv, registration]: Parameters<typeof writeSystemSpecRegistration>
  ) {
    const { retained } = yield* readAcceptedSystemSpecs(tx);
    yield* checkExecutableReleaseDependencies({
      spec: registration.spec,
      retained,
      kv,
    });
    const pendingConflict = pendingOwnerInitializationConflict(
      kv,
      readCurrentSystemSpecHash(tx),
    );
    if (pendingConflict) return yield* pendingConflict;
    const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
    yield* writeSystemSpecRegistration(tx, kv, registration);
    // Accepted declarations and their initial application fence become visible together.
    recordSelectionReadiness(kv, registration.spec, 'pending');
    // Only SystemRepo's superseded startup checkpoints belong to this transaction.
    // Publishers retain their bounds so a delayed request cannot recapture them.
    if (pending) clearOwnerStartupCheckpoints(kv, pending);
    kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
      hash: registration.spec.hash,
      localAttemptId: crypto.randomUUID(),
    });
    requestAgentImportAttempt(kv, registration.spec);
  },
);
