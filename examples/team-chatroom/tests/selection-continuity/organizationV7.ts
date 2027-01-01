import { upgradeAggregate } from '@zerospin/sdk/server';

import { organization } from '../selection/organizationV1.ts';
import { rebuiltOrganizationV2 } from '../selection/rebuiltOrganizationV2.ts';

import { recordOrdinaryMessagesV1 } from './recordOrdinaryMessagesV1.ts';
import { writeOrdinaryMessageV1 } from './writeOrdinaryMessageV1.ts';

export const organizationV7 = upgradeAggregate({
  rebuildFrom: rebuiltOrganizationV2,
  version: 7,
  contracts: {
    recordOrdinaryMessages: recordOrdinaryMessagesV1,
    writeOrdinaryMessage: writeOrdinaryMessageV1,
  },
  actors: { member: organization.actors.member },
  subscriptions: {
    memberProfilePublisher: organization.subscriptions.memberProfilePublisher,
  },
});
