import * as sdk from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

export const readVerifiedEmailsDefinitionV1 = sdk.defineServiceExternalContract(
  {
    name: 'readVerifiedEmails',
    version: 1,
    payload: {
      userId: sdk.primitives.text(),
      revision: sdk.primitives.integer(),
    },
    response: Schema.Struct({
      emails: Schema.Array(Schema.NonEmptyString),
      observedAt: Schema.Int,
    }),
  },
);
