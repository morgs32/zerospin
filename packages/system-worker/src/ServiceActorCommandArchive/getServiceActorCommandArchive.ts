import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { serviceActorCommandArchiveNameUtils } from './serviceActorCommandArchiveName.js';

export const getServiceActorCommandArchive = bindRepoNamespace(
  serviceActorCommandArchiveNameUtils,
  'SERVICE_ACTOR_COMMAND_ARCHIVE',
);
