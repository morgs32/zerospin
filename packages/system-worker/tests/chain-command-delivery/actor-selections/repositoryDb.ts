import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { organizationV1 } from './organizationV1.ts';
import { repositoryV1 } from './repositoryV1.ts';

export const repositoryDb = makeQueryDbVersion({
  models: { organization: organizationV1, repository: repositoryV1 },
});
