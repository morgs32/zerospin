import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { approvedEventV1 } from './approvedEventV1.ts';

export const approveEventV1 = makeContract({
  definition: defineServiceContract('approveEvent'),
  version: 1,
  payload: {
    eventId: primitives.id({ abbreviation: approvedEventV1.abbreviation }),
    ...approvedEventV1.attributes,
  },
  operations: { approve: approvedEventV1.operations.create },
  program: props => {
    const { payload, operations } = props;
    return operations.approve({
      resourceId: payload.eventId,
      attributes: { venue: payload.venue, endsAt: payload.endsAt },
    });
  },
});
