import {
  aggregateSelectionModels,
  defineServiceContract,
  makeContract,
} from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { directoryPublisherV1 } from './directoryPublisherV1.ts';

export const { teamInvitation } = aggregateSelectionModels(
  'directory',
  directoryPublisherV1.exposedModels,
);

export const readInvitation = makeContract({
  definition: defineServiceContract('readInvitation'),
  version: 1,
  payload: {},
  result: Schema.String,
  models: {
    directory_teamInvitation: { model: teamInvitation, fields: ['status'] },
  },
  operations: {},
  program: Effect.fn('readInvitation')(function* (props) {
    const { db } = props;
    const offer = yield* db.findFirst(teamInvitation, {});
    return offer?.status ?? 'absent';
  }),
});
