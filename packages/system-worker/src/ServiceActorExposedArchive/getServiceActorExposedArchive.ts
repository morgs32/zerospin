import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { serviceActorArchiveNameUtils } from './serviceActorArchive.js';

export const getServiceActorExposedArchive = bindRepoNamespace(
  serviceActorArchiveNameUtils,
  'SERVICE_ACTOR_EXPOSED_ARCHIVE',
);
