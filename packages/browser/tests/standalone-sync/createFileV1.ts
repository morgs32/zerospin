import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { modelId } from '@zerospin/core/models/modelId';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { counter } from '../aggregate-host.browser.ts';

import { file, fileV1 } from './fileV1.ts';

export const author = makeIdentity({
  handle: primitives.text(),
  folder: primitives.text(),
});

export const createFileV1 = makeContract({
  definition: defineAggregateContract('createFile'),
  version: 1,
  payload: {
    senderUserId: author.handle,
    id: modelId({ model: file }),
    amount: primitives.integer(),
  },
  operations: {
    update: counter.operations.update,
    create: fileV1.operations.create,
  },
  program: Effect.fn('standaloneSyncFixture.createFile')(function* (props) {
    const { operations, payload } = props;
    // The first write must roll back if the file cannot be created.
    yield* operations.update({
      resourceId: 'cnt_host',
      attributes: { amount: payload.amount },
    });
    yield* operations.create({
      resourceId: payload.id,
      attributes: {
        folderId: 'fld_docs',
        name: 'notes',
        senderUserId: payload.senderUserId,
      },
    });
  }),
});
