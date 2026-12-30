import { makeQueryDbVersion } from '@zerospin/sdk';
import {
  makeSystem,
  upgradeActor,
  upgradeAggregate,
  upgradeService,
} from '@zerospin/sdk/server';
import { expectTypeOf } from 'vitest';

import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directorySearchV2 } from './selection/directorySearchV2.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService } from './selection/profileServiceV1.ts';
import { profileSystemActorV1 } from './selection/profileSystemActorV1.ts';

export function checkSubscriptionPins() {
  expectTypeOf<keyof typeof organization.models>().toEqualTypeOf<
    'membership' | 'message'
  >();
  expectTypeOf<keyof typeof directorySearchV2.models>().toEqualTypeOf<never>();
  expectTypeOf(
    organization.subscriptions.memberProfilePublisher.actor,
  ).toEqualTypeOf(memberProfilePublisherV1);
  expectTypeOf(
    directorySearchV2.subscriptions.directoryPublisher.version,
  ).toEqualTypeOf<3>();

  upgradeAggregate({
    rebuildFrom: organization,
    version: 2,
    // @ts-expect-error Organization subscribes to profile through memberProfilePublisher.
    models: { profile: null },
  });
  upgradeService({
    rebuildFrom: directorySearchV1,
    version: 2,
    // @ts-expect-error Search subscribes to teamInvitation through directoryPublisher.
    models: { teamInvitation: null },
  });

  makeSystem({
    name: 'chatroom',
    // @ts-expect-error Organization needs Users even when services is omitted.
    aggregates: { organization: { releases: { 1: organization } } },
  });

  makeQueryDbVersion({
    models: {},
    // @ts-expect-error Browser Session bindings do not declare a release subscription.
    aggregateModels:
      directorySearchV1.subscriptions.directoryPublisher.actor.exposedModels,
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

  // @ts-expect-error The System Actor cannot publish a selection.
  upgradeActor({ from: profileSystemActorV1, subscribable: true });

  const { subscribable: _optIn, ...unpublished } = memberProfilePublisherV1;
  makeSystem({
    name: 'chatroom',
    // @ts-expect-error The registered Actor must opt in even when its name and version match.
    aggregates: { organization: { releases: { 1: organization } } },
    services: {
      users: {
        releases: {
          1: {
            ...profileService,
            actors: {
              ...profileService.actors,
              memberProfilePublisher: unpublished,
            },
          },
        },
      },
    },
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
