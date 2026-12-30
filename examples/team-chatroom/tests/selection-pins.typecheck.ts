import {
  defineServiceActor,
  makeActor,
  makeSystem,
  upgradeActor,
} from '@zerospin/sdk/server';

import { directoryPublisherV1 } from './selection/directoryPublisherV1.ts';
import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directorySearchV2 } from './selection/directorySearchV2.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService } from './selection/profileServiceV1.ts';

export function checkSubscriptionPins() {
  makeSystem({
    name: 'chatroom',
    // @ts-expect-error Organization needs Users even when services is omitted.
    aggregates: { organization: { releases: { 1: organization } } },
  });

  const aggregates = { team: { releases: { 2: directoryTeamV2 } } };
  makeSystem({
    name: 'chatroom',
    aggregates,
    // @ts-expect-error Team lacks invitationPublisher.
    services: { search: { releases: { 1: invitationSearchV1 } } },
  });
  makeSystem({
    name: 'chatroom',
    aggregates,
    services: {
      // @ts-expect-error The upgraded Search subscription requires Team version 3.
      search: { releases: { 1: directorySearchV1, 2: directorySearchV2 } },
    },
  });

  makeActor({
    definition: defineServiceActor({ name: 'directoryPublisher' }),
    version: 1,
    db: directoryPublisherV1.db,
    selections: directoryPublisherV1.selections,
    exposedModels: directoryPublisherV1.exposedModels,
    // @ts-expect-error Only Aggregate Actors declare publisher opt-in.
    subscribable: true,
  });

  const memberProfilePublisherV2 = upgradeActor({
    from: memberProfilePublisherV1,
  });
  makeSystem({
    name: 'chatroom',
    // @ts-expect-error Organization subscribes to memberProfilePublisher version 1.
    aggregates: { organization: { releases: { 1: organization } } },
    services: {
      users: {
        releases: {
          1: {
            ...profileService,
            actors: {
              ...profileService.actors,
              memberProfilePublisher: memberProfilePublisherV2,
            },
          },
        },
      },
    },
  });
}
