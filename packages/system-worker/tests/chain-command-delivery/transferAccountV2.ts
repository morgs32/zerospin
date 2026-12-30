import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountEditorV2 } from './accountEditorV2.ts';
import { accountV1 } from './actor-selections/accountV1.ts';

export const transferAccountV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: accountV1,
  actors: { editor: accountEditorV2 },
});
