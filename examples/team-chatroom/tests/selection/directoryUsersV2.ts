import { upgradeService } from '@zerospin/sdk/server';

import { directoryReaderV2 } from './directoryReaderV2.ts';
import { directoryUsers } from './directoryUsersV1.ts';

export const directoryUsersV2 = upgradeService({
  branchFrom: directoryUsers,
  version: 2,
  actors: { directoryReader: directoryReaderV2 },
});
