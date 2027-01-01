import { upgradeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { memberV1 } from '../../src/zerospin/actors/memberV1.ts';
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

upgradeActor({
  from: memberV2,
  authorize: input => {
    // @ts-expect-error Local observation cannot depend on request claims.
    void input.claims;
    return Effect.void;
  },
});

upgradeActor({
  from: memberV1,
  onEvaluatedCommand: () => Effect.void,
  authorize: input => {
    // @ts-expect-error Adding the first hook also requires local authorization.
    void input.claims;
    return Effect.void;
  },
});
