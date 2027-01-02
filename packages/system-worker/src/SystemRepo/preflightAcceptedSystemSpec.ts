import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { findAuthoredNameConflict } from './registerSystemSpec/authoredNameReservations.js';
import { checkSystemSpecCompatibility } from './registerSystemSpec/checkSystemSpecCompatibility.js';
import {
  findCurrentSystemSpec,
  readAcceptedSystemSpecs,
} from './registerSystemSpec/readAcceptedSystemSpecs.js';
import { readCurrentSystemSpecHash } from './requireAcceptedSystemSpec.js';
import { checkExecutableReleaseDependencies } from './retireRelease/readExecutableReleaseDependencies.js';
import { pendingOwnerInitializationConflict } from './selectionReadiness.js';
import type { systemRepoDbConfig } from './systemRepoDbConfig.js';

export const AGGREGATE_BRANCH_STORAGE_KEY =
  'aggregate-branch-final-page-checkpoint';
export const SERVICE_BRANCH_STORAGE_KEY = 'service-branch-resource-paging';

export const SYSTEM_REPO_PREFLIGHT_PREFIX = 'SystemRepo catalog preflight: ';

/**
 * SystemRepo checks catalog compatibility on the serving read path before a
 * candidate can provision storage. Rejection must leave the incumbent able to serve
 * its retained releases.
 *
 * 1. Inspect the catalog layout.
 * 2. Check both families' storage requirements.
 * 3. Compare declarations and unfinished initialization.
 * 4. Respect names across catalog pruning.
 */
export const preflightAcceptedSystemSpec = Effect.fn(
  'SystemRepo.preflightAcceptedSystemSpec',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  kv: SyncKvStorage;
  candidate: (() => ISystemSpec) | undefined;
  openingCatalog?: boolean;
  hasAggregateBranchStorage: boolean;
  hasServiceBranchStorage: boolean;
}) {
  const { db, candidate } = props;
  // An earlier runtime must finish its pending singleton retirements before
  // the grouped runtime can take ownership of the catalog.
  if (
    Array.from(
      props.kv.list({ prefix: 'pending-release-retirement/', limit: 1 }),
    ).length
  ) {
    return yield* makeZerospinError({
      code: 'system-spec-invalid',
      message:
        'Finish pending release retirement on the serving Worker before updating the runtime.',
    });
  }

  // 1 — An absent table needs no conversion. A populated layout without executable
  // pins cannot identify the releases that own retained work.
  const columns = db.all<{ name: string }>(
    sql`PRAGMA table_info(acceptedSystemSpecs)`,
  );
  if (columns.length === 0) {
    if (candidate) {
      yield* checkExecutableReleaseDependencies({
        spec: candidate(),
        retained: [],
        kv: props.kv,
      });
    }
    return { acceptedOwnerReleases: [], incumbentSystemSpec: null };
  }
  if (!columns.some(column => column.name === 'ownerReleases')) {
    return yield* makeZerospinError({
      code: 'system-spec-invalid',
      message:
        'The retained SystemSpec catalog predates exact owner Worker pins.',
    });
  }

  // 2 — A declared owner can open its first Chain during rollout. Empty namespaces
  // alone do not prove that its layout is compatible.
  const { retained, acceptedPins } = yield* readAcceptedSystemSpecs(db);
  for (const spec of retained) {
    if (
      !props.hasAggregateBranchStorage &&
      Object.keys(spec.aggregates).length > 0
    ) {
      return yield* makeZerospinError({
        code: 'aggregate-branch-storage-reset-required',
        message:
          'The retained Aggregate catalog predates final-page branch checkpoints and compaction pins.',
      });
    }
    // A retained Service release can still create materialization and Chain
    // storage until deployment finishes. The catalog layout must attest all
    // such releases before a candidate can serve calls.
    if (
      !props.hasServiceBranchStorage &&
      Object.keys(spec.services).length > 0
    ) {
      return yield* makeZerospinError({
        code: 'service-branch-storage-reset-required',
        message:
          'The retained Service catalog predates pageable resources. The affected Service storage requires a hard cutover.',
      });
    }
  }

  // 3 — Compare against every retained version and check unfinished initialization.
  if (retained.length > 0) {
    const columns = db.all<{ name: string }>(
      sql`PRAGMA table_info(currentSystemSpec)`,
    );
    if (
      !columns.some(column => column.name === 'currentSystemSpecHash') ||
      !columns.some(column => column.name === 'singletonId')
    ) {
      return yield* makeZerospinError({
        code: 'system-spec-invalid',
        message: 'The retained catalog predates the current SystemSpec hash.',
      });
    }
    const currentHash = readCurrentSystemSpecHash(db);
    const incoming = candidate
      ? candidate()
      : retained.find(snapshot => snapshot.hash === currentHash);
    if (!incoming) return yield* makeZerospinError('system-spec-not-accepted');
    const nameConflict = findAuthoredNameConflict(props.kv, incoming);
    if (nameConflict) return yield* nameConflict;
    // A Repo reopen can serve status and resume retirement even when its
    // executable predates the selected catalog. Deployment has its own
    // read-only eligibility check and write guard.
    if (candidate && !props.openingCatalog) {
      yield* checkExecutableReleaseDependencies({
        spec: incoming,
        retained,
        acceptedPins,
        kv: props.kv,
      });
    }
    yield* checkSystemSpecCompatibility(incoming, retained);
    const incumbent = yield* findCurrentSystemSpec(retained, currentHash);
    const pendingConflict = pendingOwnerInitializationConflict(
      props.kv,
      currentHash,
    );
    if (pendingConflict) return yield* pendingConflict;
    return {
      acceptedOwnerReleases: [...acceptedPins.values()],
      incumbentSystemSpec: incumbent ?? null,
    };
  }
  // Without an accepted snapshot, no pending initialization can belong to this catalog.
  const pendingConflict = pendingOwnerInitializationConflict(
    props.kv,
    undefined,
  );
  if (pendingConflict) return yield* pendingConflict;

  // 4 — Even with no snapshots to compare, an earlier owner can still hold a name
  // reservation.
  if (candidate) {
    const incoming = candidate();
    const nameConflict = findAuthoredNameConflict(props.kv, incoming);
    if (nameConflict) return yield* nameConflict;
    yield* checkExecutableReleaseDependencies({
      spec: incoming,
      retained,
      kv: props.kv,
    });
  }
  return { acceptedOwnerReleases: [], incumbentSystemSpec: null };
});
