import { describe, expect, it } from '@effect/vitest';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { defineAggregate } from '@zerospin/sdk';
import {
  makeService,
  makeSystem,
  makeSystemSpec,
  upgradeService,
} from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use Team Chatroom's registered definition.
import { team } from '../src/zerospin/team.ts';

import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directory } from './selection/directoryV1.ts';
import { profileService, users } from './selection/profileServiceV1.ts';
import { profileSystemActorV1 } from './selection/profileSystemActorV1.ts';
import { profile } from './selection/profileV1.ts';

describe('Subscription upgrades', () => {
  it('requires a rebuild when a shared Service table would retain rows of another Aggregate', () => {
    expect(() =>
      upgradeService({
        branchFrom: directorySearchV1,
        version: 2,
        subscriptions: {
          directory: {
            aggregate: defineAggregate({ name: 'other' }),
            version: 2,
            actor: directory,
          },
        },
      }),
    ).toThrow(
      'Service subscription directory requires rebuildFrom to change Aggregate',
    );
  });

  it('preserves authored System grants when a later release adds a subscription', () => {
    const next = upgradeService({
      rebuildFrom: profileService,
      version: 2,
      subscriptions: {
        directory: { aggregate: team, version: 2, actor: directory },
      },
    });
    const system = makeSystem({
      name: 'chatroom',
      aggregates: { team: { releases: { 2: directoryTeamV2 } } },
      services: { users: { releases: { 1: profileService, 2: next } } },
    });
    const releases = makeSystemSpec({ system }).services.users?.releases;
    expect(releases?.[1]?.actors.system).toBe(1);
    expect(releases?.[2]?.actors.system).toBe(2);
    expect(releases?.[2]?.contracts).toMatchObject({
      saveProfile: 1,
      importSelection_directory: 2,
    });
  });

  it('keeps authored grants when removing the initial subscription', () => {
    const first = makeService({
      definition: users,
      version: 1,
      models: { profile },
      actors: { system: profileSystemActorV1 },
      subscriptions: {
        directory: { aggregate: team, version: 2, actor: directory },
      },
    });
    const next = upgradeService({
      rebuildFrom: first,
      version: 2,
      subscriptions: { directory: null },
    });
    const system = makeSystem({
      name: 'chatroom',
      aggregates: { team: { releases: { 2: directoryTeamV2 } } },
      services: { users: { releases: { 1: first, 2: next } } },
    });
    const releases = makeSystemSpec({ system }).services.users?.releases;
    expect(releases?.[2]?.contracts).toEqual({ saveProfile: 1 });
    expect(releases?.[2]?.actors.system).toBe(2);
  });

  it('rejects an orphaned selection grant in a portable System', () => {
    const system = makeSystem({
      name: 'chatroom',
      aggregates: { team: { releases: { 2: directoryTeamV2 } } },
      services: { search: { releases: { 1: directorySearchV1 } } },
    });
    const spec = makeSystemSpec({ system });
    Reflect.deleteProperty(spec.services.search!.releases[1]!, 'subscriptions');
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      'Missing subscription for importSelection_directory',
    );
  });

  it('makes a restored namespace a new subscriber, even for the same source', () => {
    const removed = upgradeService({
      rebuildFrom: directorySearchV1,
      version: 2,
      subscriptions: { directory: null },
    });
    const restored = upgradeService({
      rebuildFrom: removed,
      version: 3,
      subscriptions: {
        directory: { aggregate: team, version: 2, actor: directory },
      },
    });
    const system = makeSystem({
      name: 'chatroom',
      aggregates: { team: { releases: { 2: directoryTeamV2 } } },
      services: {
        search: { releases: { 1: directorySearchV1, 2: removed, 3: restored } },
      },
    });
    const releases = makeSystemSpec({ system }).services.search?.releases;
    expect(releases?.[1]?.contracts.importSelection_directory).toBe(1);
    expect(releases?.[2]?.subscriptions).toBeUndefined();
    expect(releases?.[3]?.contracts.importSelection_directory).toBe(3);
  });
});
