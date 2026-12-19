import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { aggregateExpiryV1 } from '../declarations/agents/aggregateExpiryV1.ts';
import { serviceExpiryV1 } from '../declarations/agents/serviceExpiryV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';

import { accountV1 } from './accountV1.ts';
import { accountV2 } from './accountV2.ts';
import { mailboxV1 } from './mailboxV1.ts';
import { mailboxV2 } from './mailboxV2.ts';
import { organizationV1 } from './organizationV1.ts';
import { organizationV2 } from './organizationV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const system = makeSystem({
  name: 'service-publication',
  aggregates: {
    account: { releases: { 1: accountV1, 2: accountV2 } },
    mailbox: { releases: { 1: mailboxV1, 2: mailboxV2 } },
    organization: { releases: { 1: organizationV1, 2: organizationV2 } },
    'agent-account': {
      releases: { 1: agentAccountV1 },
      agents: { 'aggregate-expiry': aggregateExpiryV1 },
    },
  },
  services: {
    reservations: { releases: { 1: reservationsV1 } },
    'agent-reservations': {
      releases: { 1: agentReservationsV1 },
      agents: { 'service-expiry': serviceExpiryV1 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({
  system,
});
