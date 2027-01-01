import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authenticate } from '../../../../packages/system-worker/tests/aggregate-adapter-failures/replay/memberV1.ts';
import { memberV2 } from '../../../../packages/system-worker/tests/aggregate-adapter-failures/replay/memberV2.ts';
import { sendMessageV1 } from '../../../../packages/system-worker/tests/aggregate-adapter-failures/replay/sendMessageV1.ts';
import { chatIdentity } from '../../../../packages/system-worker/tests/aggregate-adapter-failures/replay/sendMessageV2.ts';

export const memberV4 = upgradeActor({
  from: memberV2,
  version: 4,
  authentication: {
    identity: makeIdentity({ ...chatIdentity, accountId: primitives.text() }),
    credentialsSchema: Schema.String,
    authenticate,
  },
  up: {
    identity: identity => ({ ...identity, accountId: identity.userId }),
  },
  guards: {
    sendMessage: ({ identity, access }) =>
      Effect.gen(function* () {
        if (
          identity.accountId !== 'alice' ||
          (yield* access.role) !== 'writer'
        ) {
          return yield* Effect.die('wrong receiving replay facts');
        }
      }),
  },
  contracts: { sendMessage: sendMessageV1 },
});
