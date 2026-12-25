import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authorIdentity } from './authorIdentity.ts';
import { draftV1 } from './draftV1.ts';

export const editDraftV1 = makeContract({
  definition: defineAggregateContract('editDraft'),
  version: 1,
  payload: {
    subject: primitives.text(),
    editorId: authorIdentity.userId,
    editedAt: primitives.date({ defaultValue: new Date(0) }),
    link: primitives.json({ schema: Schema.URLFromString, nullable: true }),
  },
  models: { draft: { model: draftV1, fields: [] } },
  failures: { rowNotFound: RowNotFound },
  guard: ({ db }) =>
    db
      .findFirstOrThrow(draftV1, { where: { id: 'dft_one' } })
      .pipe(Effect.asVoid),
  operations: { update: draftV1.operations.update },
  program: ({ payload, operations }) => {
    payload.subject = payload.subject.trim();
    if (payload.link) payload.link.hash = 'preview';
    return operations.update({
      resourceId: 'dft_one',
      attributes: { subject: payload.subject },
    });
  },
});
