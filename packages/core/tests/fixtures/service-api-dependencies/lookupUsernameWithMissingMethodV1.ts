import { makeServiceExternalContractRelease } from '@zerospin/core/contracts/make/makeServiceExternalContractRelease';
import * as Effect from 'effect/Effect';

import {
  lookupUsernameDefinition,
  lookupUsernameV1,
} from './lookupUsernameV1.ts';
import { usersV1 } from './usersV1.ts';

export const lookupUsernameWithMissingMethodV1 =
  makeServiceExternalContractRelease(lookupUsernameDefinition, {
    serviceApis: {
      users: {
        release: usersV1,
        // @ts-expect-error Users v1 only declares findUsername.
        methods: ['findEmail'],
      },
    },
    request: () => Effect.succeed(''),
    onSuccess: lookupUsernameV1.external.onSuccess,
    onFailure: lookupUsernameV1.external.onFailure,
  });
