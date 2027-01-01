import type { IDb } from '@zerospin/core/drizzle/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  getOwnerReleaseBindingName,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

/** Read the retained immutable facts used by registration and its read-only preflight. */
export const readAcceptedSystemSpecs = Effect.fn(
  'SystemRepo.readAcceptedSystemSpecs',
)(function* (db: Pick<IDb<typeof systemRepoDbConfig>, 'select'>) {
  const retained: ISystemSpec[] = [];
  const acceptedPins = new Map<string, IOwnerReleaseIdentity>();
  for (const row of db
    .select()
    .from(systemRepoDbConfig.schema.acceptedSystemSpecs)
    .all()) {
    const snapshot = yield* systemRepoDbConfig.tables.acceptedSystemSpecs
      .decodeRow(row)
      .pipe(
        mapParseError({
          code: 'system-spec-invalid',
          prefix: 'Retained SystemSpec is invalid',
        }),
      );
    if (
      snapshot.hash !== snapshot.spec.hash ||
      hashSystemSpec(snapshot.spec) !== snapshot.hash
    ) {
      return yield* makeZerospinError({
        code: 'system-spec-invalid',
        message: `Retained SystemSpec ${row.hash} hash does not match its content`,
      });
    }
    retained.push(snapshot.spec);
    for (const pin of snapshot.ownerReleases) {
      const bindingName = getOwnerReleaseBindingName(pin.release);
      const previous = acceptedPins.get(bindingName);
      if (previous !== undefined && !isEqual(previous, pin)) {
        return yield* makeZerospinError({
          code: 'system-spec-invalid',
          message:
            'Retained owner Worker pins disagree for ' +
            JSON.stringify(pin.release) +
            '.',
        });
      }
      acceptedPins.set(bindingName, pin);
    }
  }
  return { retained, acceptedPins };
});

/** Refuse a retained catalog whose current hash does not identify a snapshot. */
export const findCurrentSystemSpec = Effect.fn(
  'SystemRepo.findCurrentSystemSpec',
)(function* (
  retained: readonly ISystemSpec[],
  currentHash: string | undefined,
) {
  const current = retained.find(spec => spec.hash === currentHash);
  if (!current && (retained.length > 0 || currentHash !== undefined)) {
    return yield* makeZerospinError({
      code: 'system-spec-invalid',
      message: 'The retained catalog does not identify its current SystemSpec.',
    });
  }
  return current;
});
