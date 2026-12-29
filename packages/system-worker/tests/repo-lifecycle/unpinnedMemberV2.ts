import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { unpinnedMemberV1 } from './unpinnedMemberV1.ts';

export const unpinnedMemberV2 = upgradeActor({
  from: unpinnedMemberV1,
  accessSchema: Schema.Struct({ role: Schema.NonEmptyString }),
  authorize: () => Effect.succeed({ role: 'reader' }),
});
