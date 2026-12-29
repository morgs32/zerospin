import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { unpinnedReaderV1 } from './unpinnedReaderV1.ts';

export const unpinnedReaderV2 = upgradeActor({
  from: unpinnedReaderV1,
  accessSchema: Schema.Struct({ role: Schema.NonEmptyString }),
  authorize: () => Effect.succeed({ role: 'reader' }),
});
