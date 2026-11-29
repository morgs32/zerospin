import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { attachmentsV1 } from './src/zerospin/attachmentsV1.ts';
import { teamV1 } from './src/zerospin/teamV1.ts';

export const ownerReleaseSources = {
  services: {
    attachments: {
      1: { module: './src/zerospin/attachmentsV1.ts', export: 'attachmentsV1' },
    },
  },
  aggregates: {
    team: { 1: { module: './src/zerospin/teamV1.ts', export: 'teamV1' } },
  },
};

export default makeConfig({
  wrangler: {
    r2_buckets: [
      { binding: 'PUBLIC_FILES', bucket_name: 'team-chat-public-files' },
    ],
  },
  systemId: 'sys_teamchatfiles',
  system: makeSystem({
    name: 'team-chat-files',
    services: { attachments: { releases: { 1: attachmentsV1 } } },
    aggregates: { team: { releases: { 1: teamV1 } } },
  }),
});
