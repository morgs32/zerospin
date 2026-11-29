import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import {
  getOwnerReleaseBindingName,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { checkAgentSelections } from './checkAgentSelections.js';
import { checkSystemSpecCompatibility } from './checkSystemSpecCompatibility.js';
import { readAcceptedSystemSpecs } from './readAcceptedSystemSpecs.js';

/** Compare all immutable facts before retaining one complete accepted SystemSpec. */
export const registerSystemSpecTx = makeTx('SystemRepo.registerSystemSpecTx')(
  function* (
    tx: ITx<typeof systemRepoDbConfig>,
    {
      spec,
      ownerReleases,
    }: {
      spec: ISystemSpec;
      ownerReleases: readonly IOwnerReleaseIdentity[];
    },
  ) {
    const table = systemRepoDbConfig.schema.acceptedSystemSpecs;
    const { retained, acceptedPins } = yield* readAcceptedSystemSpecs(tx);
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
          : spec.services[release.serviceName]?.releases[
              release.serviceVersion
            ];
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
    const currentHash = readCurrentSystemSpecHash(tx);
    yield* checkAgentSelections(spec, retained, currentHash);
    if (currentHash === spec.hash) return;
    if (!alreadyAccepted) {
      yield* checkSystemSpecCompatibility(spec, retained);
      const row = yield* systemRepoDbConfig.tables.acceptedSystemSpecs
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
      tx.insert(table).values(row).run();
    }
    const current = systemRepoDbConfig.schema.currentSystemSpec;
    tx.insert(current)
      .values({ singletonId: 1, currentSystemSpecHash: spec.hash })
      .onConflictDoUpdate({
        target: current.singletonId,
        set: { currentSystemSpecHash: spec.hash },
      })
      .run();
  },
);
