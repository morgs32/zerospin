import type { IDb } from '@zerospin/core/drizzle/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  OwnerReleaseIdentitySchema,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { retryFailedAggregateInstallations } from './recordAgentInstallations.js';
import {
  prepareSystemSpecRegistration,
  registerSystemSpecTx,
} from './registerSystemSpecTx.js';

/**
 * SystemRepo checks the complete deployment snapshot before changing which
 * declarations new work will use.
 *
 * 1. Verify portable content.
 * 2. Check the executable bindings.
 * 3. Compare with retained snapshots.
 * 4. Commit the selection and arrange recovery.
 */
export const registerSystemSpec = makeFn('SystemRepo.registerSystemSpec')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    kv: DurableObjectStorage['kv'];
    systemId: string;
    spec: ISystemSpec;
    ownerReleases: readonly IOwnerReleaseIdentity[];
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  }) {
    const {
      db,
      kv,
      systemId,
      spec: incomingSpec,
      ownerReleases: incomingReleases,
      commitWithRecovery,
    } = props;

    // 1 — Recompute the hash from decoded facts. A supplied hash alone cannot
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

    // 2 — A pin identifies deployed code in one System. The portable content hash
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

    // 3 — Even a repeated deployment must agree with retained pins. The current
    // hash can retry failed installations without another catalog entry.
    const registration = yield* prepareSystemSpecRegistration(db, kv, {
      spec,
      ownerReleases,
    });
    if (registration === null) {
      yield* Effect.sync(() =>
        db.transaction(() => retryFailedAggregateInstallations(kv, spec)),
      ).pipe(commitWithRecovery);
      return;
    }

    // 4 — Persist the current hash, Agent changes and pending owner initialization
    // together so a restart can finish activating the selected releases.
    yield* registerSystemSpecTx(db, kv, registration).pipe(commitWithRecovery);
  },
);
