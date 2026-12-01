import { makeConfig } from '@zerospin/core/system/make/makeConfig';

import { system } from './src/zerospin/system.ts';

export const ownerReleaseSources = {
  services: {
    attachments: {
      1: {
        module: './src/zerospin/modules/attachmentsV1.ts',
        export: 'attachmentsV1',
      },
    },
  },
  aggregates: {
    team: { 1: { module: './src/zerospin/teamV1.ts', export: 'teamV1' } },
  },
};

export default makeConfig({
  wrangler: {
    vars: {
      CLERK_AUTHORIZED_PARTIES:
        process.env.CLERK_AUTHORIZED_PARTIES ??
        'https://team-chat.zerospin.localhost',
    },
    r2_buckets: [
      { binding: 'PUBLIC_FILES', bucket_name: 'team-chat-public-files' },
    ],
  },
  systemId: 'sys_teamchatfiles',
  system,
});
