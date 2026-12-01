import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { api } from './api.ts';
import { attachmentsV1 } from './modules/attachmentsV1.ts';
import { teamV1 } from './teamV1.ts';

export const system = makeSystem({
  name: 'team-chatroom',
  api,
  services: { attachments: { releases: { 1: attachmentsV1 } } },
  aggregates: { team: { releases: { 1: teamV1 } } },
});
