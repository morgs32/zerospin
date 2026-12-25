import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

import { reader } from './readerV1.ts';
import { reserve } from './reserveV1.ts';

export const replayGuard = vi.fn();
export const readerV2 = upgradeActor({
  from: reader,
  session: null,
  deprecated: { contracts: { reserve } },
  guards: {
    reserve: ({ identity, claims, access }) =>
      Effect.gen(function* () {
        const role = yield* access.role;
        replayGuard(identity, claims, role);
        if (role !== 'reader') {
          return yield* makeZerospinError('reader-required');
        }
      }),
  },
});
