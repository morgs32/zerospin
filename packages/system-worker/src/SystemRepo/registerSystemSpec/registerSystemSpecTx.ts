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

import { getHostedReleases } from '../../hostedBundleManifest.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import {
  checkExecutableReleaseDependencies,
  isDeclaredRetired,
} from '../retireRelease/readExecutableReleaseDependencies.js';
import {
  clearOwnerStartupCheckpoints,
  LOCAL_SELECTION_REGISTRATION_ID,
  pendingOwnerInitializationConflict,
  recordSelectionReadiness,
  selectionReadinessKey,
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
import { checkSystemSpecCompatibility } from './checkSystemSpecCompatibility.js';
import {
  findCurrentSystemSpec,
  readAcceptedSystemSpecs,
} from './readAcceptedSystemSpecs.js';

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
  yield* checkExecutableReleaseDependencies({
    spec,
    retained,
    acceptedPins,
    kv,
  });
  const previous = yield* findCurrentSystemSpec(retained, currentHash);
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
  return {
    previous,
    row,
    spec,
    freshRetirements: getHostedReleases(spec).filter(
      release =>
        isDeclaredRetired(spec, release) &&
        !retained.some(snapshot =>
          getHostedReleases(snapshot).some(
            previous =>
              isEqual(previous, release) &&
              !isDeclaredRetired(snapshot, previous),
          ),
        ),
    ),
  };
});

export const writeSystemSpecRegistration = Effect.fn(
  'SystemRepo.writeSystemSpecRegistration',
)(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  kv: DurableObjectStorage['kv'],
  {
    row,
    spec,
    freshRetirements,
  }: NonNullable<
    Effect.Success<ReturnType<typeof prepareSystemSpecRegistration>>
  >,
) {
  const nameConflict = findAuthoredNameConflict(kv, spec);
  if (nameConflict) return yield* nameConflict;
  reserveAuthoredNames(kv, spec);
  // A history-only release on a fresh catalog never gains application access
  // while the rest of the candidate initializes.
  for (const release of freshRetirements) {
    kv.put(selectionReadinessKey(release), 'history-only');
  }
  if (row) {
    tx.insert(systemRepoDbConfig.schema.acceptedSystemSpecs).values(row).run();
  }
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
    const { retained, acceptedPins } = yield* readAcceptedSystemSpecs(tx);
    yield* checkExecutableReleaseDependencies({
      spec: registration.spec,
      retained,
      acceptedPins,
      kv,
    });
    const currentHash = readCurrentSystemSpecHash(tx);
    const pendingConflict = pendingOwnerInitializationConflict(kv, currentHash);
    if (pendingConflict) return yield* pendingConflict;
    const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
    yield* writeSystemSpecRegistration(tx, kv, registration);
    // Accepted declarations and their initial application fence become visible together.
    recordSelectionReadiness(kv, registration.spec, 'pending');
    // Only SystemRepo's superseded startup checkpoints belong to this transaction.
    // Publishers retain their bounds so a delayed request cannot recapture them.
    if (pending) clearOwnerStartupCheckpoints(kv, pending);
    const localAttemptId = crypto.randomUUID();
    if (currentHash !== registration.spec.hash) {
      // First-use readiness belongs to the serving selection. Its discriminator
      // survives clearing the pending startup marker and stays stable on a no-op.
      kv.put(LOCAL_SELECTION_REGISTRATION_ID, localAttemptId);
    }
    kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
      hash: registration.spec.hash,
      localAttemptId,
    });
  },
);
