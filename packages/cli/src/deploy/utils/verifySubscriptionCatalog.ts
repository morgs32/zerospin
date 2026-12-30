import type { ISystemApiRpc } from '@zerospin/core/systemApi/ISystemApiRpc';
import type { IApi } from '@zerospin/core/utils/getApi/getApi';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

/** A nonempty catalog must resolve a current snapshot. Once releases retire,
 * neither that snapshot nor the Worker pins enumerate all retained imports. */
export const verifySubscriptionCatalog = Effect.fn('verifySubscriptionCatalog')(
  function* (
    preflight: Effect.Success<
      ReturnType<IApi<ISystemApiRpc>['preflightDeployment']>
    >,
  ) {
    if (preflight.verifiedSubscriptionTimestamps === true) return;
    if (
      preflight.incumbentSystemSpec === null &&
      Array.isArray(preflight.acceptedOwnerReleases) &&
      preflight.acceptedOwnerReleases.length === 0
    ) {
      return;
    }
    return yield* makeZerospinError({
      code: 'system-spec-invalid',
      message:
        'SystemRepo did not verify publisher timestamps on all retained subscription contracts.',
    });
  },
);
