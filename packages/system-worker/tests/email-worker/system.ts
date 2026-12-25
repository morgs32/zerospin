import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { mailboxV1 } from './mailboxV1.ts';

export const system = makeSystem({
  name: 'email-worker',
  aggregates: { mailbox: { releases: { 1: mailboxV1 } } },
  services: {},
});

// oxlint-disable-next-line import/no-default-export -- The workerd fixture loads the default config.
export default makeConfig({ system });
