import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { attachmentsV1 } from './src/attachmentsV1.ts';
import { teamV1 } from './src/team.ts';
import { teamV2 } from './src/teamV2.ts';

export const ownerReleaseSources = {
  services: {
    attachments: {
      1: { module: './src/attachmentsV1.ts', export: 'attachmentsV1' },
    },
  },
  aggregates: {
    team: {
      1: { module: './src/team.ts', export: 'teamV1' },
      2: { module: './src/teamV2.ts', export: 'teamV2' },
    },
  },
};
export default makeConfig({
  wrangler: {
    r2_buckets: [
      { binding: 'ATTACHMENTS', bucket_name: 'team-chat-attachments' },
    ],
  },
  systemId: 'sys_teamchat',
  system: makeSystem({
    name: 'team-chat',
    services: { attachments: { releases: { 1: attachmentsV1 } } },
    aggregates: { team: { releases: { 1: teamV1, 2: teamV2 } } },
  }),
});
