import {
  defineServiceActor,
  makeActor,
  makeSystem,
  upgradeActor,
} from '@zerospin/sdk/server';

import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directorySearchV2 } from './selection/directorySearchV2.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directory } from './selection/directoryV1.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { memberProfiles } from './selection/memberProfilesV1.ts';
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
    definition: defineServiceActor({ name: 'directory' }),
    version: 1,
    db: directory.db,
    selections: directory.selections,
    exposedModels: directory.exposedModels,
    // @ts-expect-error Only Aggregate Actors declare publisher opt-in.
    subscribable: true,
  });

  const memberProfilesV2 = upgradeActor({ from: memberProfiles });
  makeSystem({
    name: 'chatroom',
    // @ts-expect-error Organization subscribes to memberProfiles version 1.
    aggregates: { organization: { releases: { 1: organization } } },
    services: {
      users: {
        releases: {
          1: {
            ...profileService,
            actors: {
              ...profileService.actors,
              memberProfiles: memberProfilesV2,
            },
          },
        },
      },
    },
  });
}
