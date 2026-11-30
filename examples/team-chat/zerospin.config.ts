import { makeConfig } from '@zerospin/core/system/make/makeConfig';

import { system } from './src/zerospin/system.ts';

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
  system,
});
