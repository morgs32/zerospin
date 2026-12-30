import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { repositoryDb } from '../declarations/models/repositoryDb.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';

import { accountEditorV1 } from './actor-selections/accountEditorV1.ts';

export const accountEditorV2 = upgradeActor({
  from: accountEditorV1,
  authentication: {
    ...accountEditorV1.authentication,
    identity: makeIdentity({ editorId: primitives.text() }),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: { editorId: credentials }, claims: {} }),
  },
  up: { identity: ({ userId }) => ({ editorId: userId }) },
  down: { identity: ({ editorId }) => ({ userId: editorId }) },
  selections: {
    repository: repositoryDb.findMany(repositoryV1, {
      where: { owner: { admin: { ne: sql.placeholder('editorId') } } },
    }),
  },
  guards: {
    edit: ({ identity }) =>
      identity.editorId === 'alice'
        ? Effect.void
        : Effect.die('Expected Alice’s adapted editor identity'),
  },
});
