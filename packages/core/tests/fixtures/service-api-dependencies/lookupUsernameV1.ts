import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { completeLookupV1 } from './completeLookupV1.ts';
import { lookupUsernameDefinition } from './lookupUsernameDefinition.ts';
import { usersV1 } from './usersV1.ts';

export const lookupUsernameV1 = makeExternalContract({
  definition: lookupUsernameDefinition,
  serviceApis: { directory: { release: usersV1, methods: ['findUsername'] } },
  request: ({ serviceApis }) =>
    serviceApis.directory
      .findUsername('MORGAN')
      .pipe(
        Effect.flatMap(result =>
          result._tag === 'Failure'
            ? ensureZerospinError({
                code: 'service-api-read-failed',
                error: result.failure,
              })
            : Effect.succeed(result.success),
        ),
      ),
  continuation: completeLookupV1,
});
