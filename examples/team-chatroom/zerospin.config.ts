import { makeConfig } from '@zerospin/core/system/make/makeConfig';

import { system } from './src/zerospin/system.ts';

export default makeConfig({
  wrangler: {
    vars: {
      CLERK_AUTHORIZED_PARTIES:
        process.env.CLERK_AUTHORIZED_PARTIES ??
        'https://team-chatroom.zerospin.localhost',
    },
    r2_buckets: [
      { binding: 'PUBLIC_FILES', bucket_name: 'team-chatroom-public-files' },
    ],
  },
  system,
});
