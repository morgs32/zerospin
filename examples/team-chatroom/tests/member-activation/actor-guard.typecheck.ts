import { upgradeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { memberV1 } from '../../src/zerospin/actors/memberV1.ts';
import { memberV2 } from '../../src/zerospin/actors/memberV2.ts';
import { sendMessageV2 } from '../../src/zerospin/contracts/sendMessageV2.ts';
import { setTeamAdminV1 } from '../../src/zerospin/contracts/setTeamAdminV1.ts';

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

upgradeActor({
  from: memberV2,
  scheduledContracts: { setTeamAdmin: setTeamAdminV1 },
  onEvaluatedCommand: ({ scheduleCommand, cancelScheduledCommand, identity }) =>
    Effect.gen(function* () {
      const key = 'test';
      const at = 1234;
      yield* scheduleCommand(setTeamAdminV1, {
        key,
        at,
        payload: { userId: identity.userId, admin: true },
      });
      yield* cancelScheduledCommand(key);
      // @ts-expect-error A Session grant cannot authorize a schedule.
      yield* scheduleCommand(sendMessageV2, {
        key,
        at,
        payload: { messageId: 'msg_one', body: 'hi', attachments: [] },
      });
      // @ts-expect-error The scheduled payload must match the declared contract.
      yield* scheduleCommand(setTeamAdminV1, { key, at, payload: {} });
    }),
});
