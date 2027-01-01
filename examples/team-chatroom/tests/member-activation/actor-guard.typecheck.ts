import { upgradeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { memberV2 } from '../../src/zerospin/actors/memberV2.ts';

upgradeActor({
  from: memberV2,
  guards: {
    sendMessage: ({ db }) => {
      // @ts-expect-error Owner guards cannot use the Actor's private resources.
      void db.models.memberActivity;
      return Effect.void;
    },
  },
});
