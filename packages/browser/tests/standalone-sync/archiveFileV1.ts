import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { modelId } from '@zerospin/core/models/modelId';
import * as Effect from 'effect/Effect';

import { fileV1 } from './fileV1.ts';
import { folder, folderV1 } from './folderV1.ts';

export const archiveFileV1 = makeAggregateContractRelease(
  defineAggregateContract('archiveFile'),
  {
    version: 1,
    payload: { destination: modelId({ model: folder }) },
    operations: {
      create: folderV1.operations.create,
      move: fileV1.operations.move,
    },
    program: Effect.fn('standaloneSyncFixture.archiveFile')(function* (props) {
      const { operations, payload } = props;
      yield* operations.create({
        resourceId: payload.destination,
        attributes: {},
      });
      yield* operations.move({
        resourceId: 'fil_note',
        property: 'folderId',
        prevId: 'fld_docs',
        nextId: payload.destination,
      });
    }),
  },
);
