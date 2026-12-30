import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { AggregateError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';

import { checkoutStatusV1 } from './checkoutStatusV1.ts';

export function makeRecordCheckoutNote() {
  return makeContract({
    definition: defineAggregateContract('recordCheckoutNote'),
    version: 1,
    payload: { noteId: primitives.id({ abbreviation: 'chs' }) },
    failures: {
      forbidden: AggregateError.schema({ code: 'checkout-note-forbidden' }),
    },
    operations: { create: checkoutStatusV1.operations.create },
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: payload.noteId,
        attributes: { reason: 'recorded' },
      }),
  });
}
