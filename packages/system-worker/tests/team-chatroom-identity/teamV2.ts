import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { adminV2 } from './adminV2.ts';
import { copyAttachmentV1 } from './contracts/copyAttachmentV1.ts';
import { finishAttachmentV1 } from './contracts/finishAttachmentV1.ts';
import { memberV2 } from './memberV2.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { moderatorV1 } from './moderatorV1.ts';
import { teamSystemActorV2 } from './teamSystemActorV2.ts';

export const teamV2 = makeAggregate({
  definition: defineAggregate({ name: 'team' }),
  version: 2,
  aggregateApiGrants: [
    { aggregateName: 'user', aggregateVersion: 1, methods: ['ownsOriginal'] },
  ],
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  actors: {
    system: teamSystemActorV2,
    admin: adminV2,
    member: memberV2,
    moderator: moderatorV1,
  },

  external: { copyAttachment: copyAttachmentV1 },
  contracts: { finishAttachment: finishAttachmentV1 },
});
