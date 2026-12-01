import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { attachmentsV1 } from './modules/attachmentsV1.ts';
import { teamV1 } from './teamV1.ts';

export const system = makeSystem({
  name: 'team-chat-files',
  services: { attachments: { releases: { 1: attachmentsV1 } } },
  aggregates: { team: { releases: { 1: teamV1 } } },
});
