import { makeConfig } from '@zerospin/core/system/make/makeConfig';

import { system } from './src/zerospin/system.ts';

export default makeConfig({
  wrangler: {
    r2_buckets: [
      { binding: 'PUBLIC_FILES', bucket_name: 'team-chat-public-files' },
    ],
  },
  systemId: 'sys_teamchatfiles',
  system,
});
