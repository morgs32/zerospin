import * as sdk from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

import { invitationAction } from '../models/invitationActionV1.ts';

export const readVerifiedEmailsDefinitionV1 = sdk.defineServiceExternalContract(
  {
    name: 'readVerifiedEmails',
    version: 1,
    payload: {
      userId: sdk.primitives.text(),
      revision: sdk.primitives.integer(),
      actionId: sdk.modelId({ model: invitationAction, nullable: true }),
    },
    response: Schema.Struct({
      emails: Schema.Array(Schema.NonEmptyString),
      observedAt: Schema.Int,
    }),
  },
);
