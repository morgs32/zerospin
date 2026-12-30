import { describe, expect, it } from '@effect/vitest';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { defineAggregate } from '@zerospin/sdk';
import {
  makeService,
  makeSystem,
  makeSystemSpec,
  upgradeAggregate,
  upgradeService,
} from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { env } from 'cloudflare:workers';
import { Effect, Exit } from 'effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Route the registered Team Chatroom releases through SystemRepo and AggregateVersionRepo. */
import { subscribeAggregateSelection } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionEnrollment.ts';
import { aggregateSelectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import type { IAggregateOperations } from '../../../packages/system-worker/src/ownerOperations/ownerReleaseWorkerBindings.ts';
import { initializeInstanceSelections } from '../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { system } from '../src/zerospin/system.ts';
import { team } from '../src/zerospin/team.ts';
import { teamV1 } from '../src/zerospin/teamV1.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directory } from './selection/directoryV1.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { profileService, users } from './selection/profileServiceV1.ts';
import { profileSystemActorV1 } from './selection/profileSystemActorV1.ts';
import { profile } from './selection/profileV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const original = makeSystemSpec({ system });
const teamV3 = upgradeAggregate({ branchFrom: teamV2, version: 3 });
const usersV2 = upgradeService({ branchFrom: usersV1, version: 2 });
const usersV3 = upgradeService({
  branchFrom: usersV2,
  version: 3,
  subscriptions: {
    teamInvitations: {
      aggregate: team,
      version: 3,
      actor: teamV3.actors.invitationPublisher,
    },
  },
});
const aggregates = {
  ...system.aggregates,
  team: { releases: { 1: teamV1, 2: teamV2, 3: teamV3 } },
};
const inherited = makeSystemSpec({
  system: makeSystem({
    ...system,
    aggregates,
    services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
  }),
});
const repinned = makeSystemSpec({
  system: makeSystem({
    ...system,
    aggregates,
    services: { users: { releases: { 1: usersV1, 2: usersV2, 3: usersV3 } } },
  }),
});

const disconnected = new Error('lost catch-up reply');

function openPublisher(release: IAnyAggregateRelease) {
  return Effect.gen(function* () {
    const db = yield* openHarnessDb(
      makeResourceDbConfig({
        models: release.models,
        otherTables: aggregateSelectionDbConfig.tables,
      }),
    );
    const { recoveryRegistry } = yield* openSelectionAlarms;
    const baselines: ISelectionBinding[] = [];
    const publisher = { registered: original, baselines };
    const queue = makeSelectionFanoutQueue({
      db,
      recoveryRegistry,
      admitAggregateSelection: ({ binding, inputs }) => {
        expect(inputs).toMatchObject([{ _tag: 'Initial', sourceIndex: 0 }]);
        baselines.push(binding);
        return Effect.succeed([
          {
            binding,
            sourceIndex: 0,
            applied: true,
            id: 'cmd_initial',
            destinationIndex: 1,
          },
        ]);
      },
    });
    const routing: Pick<
      IAggregateOperations,
      'subscribeAggregateSelection' | 'catchupAggregateSelection'
    > = {
      async subscribeAggregateSelection(key, subscription) {
        await Effect.runPromise(
          subscribeAggregateSelection({
            key,
            subscription,
            db,
            commitWithRecovery: recoveryRegistry.commitWithRecovery,
            activate: async () => {},
            getRelease: () => release,
            getSystemSpec: () => Effect.succeed(publisher.registered),
          }),
        );
        return {
          result: { _tag: 'Success', success: undefined },
          telemetry: { logs: [], spans: [], links: [] },
        };
      },
      async catchupAggregateSelection(_, { binding }) {
        await Effect.runPromise(queue.catchup(binding));
        // The next deployment must reuse the acknowledged stream after a lost reply.
        throw disconnected;
      },
    };
    Object.assign(env, { ZEROSPIN_HOSTED_INSTANCE_ROUTING: routing });
    return publisher;
  });
}

describe('Subscription upgrades', () => {
  it.effect.each([
    {
      release: teamV2,
      serviceVersion: 1,
      catalogs: [original, inherited, repinned],
      behavior: 'keeps Team 2 pinned and shares its stream with Users 2',
    },
    {
      release: teamV3,
      serviceVersion: 3,
      catalogs: [inherited, repinned],
      behavior: 'starts a Team 3 stream only when Users 3 explicitly repins',
    },
  ])('$behavior', ({ release, serviceVersion, catalogs }) =>
    Effect.gen(function* () {
      for (const aggregateId of ['red', 'blue']) {
        const source = {
          systemId: system.name,
          aggregateName: 'team',
          aggregateId,
          aggregateVersion: release.version,
        };
        const binding = {
          ...source,
          serviceName: 'users',
          serviceVersion,
          actorName: 'invitationPublisher',
          actorVersion: 1,
          namespace: 'teamInvitations',
        };
        const publisher = yield* openPublisher(release);
        for (const catalog of catalogs) {
          publisher.registered = catalog;
          if (release === teamV3 && catalog === inherited) {
            yield* initializeInstanceSelections(catalog, source);
            expect(publisher.baselines).toEqual([]);
            continue;
          }
          const result = yield* Effect.exit(
            initializeInstanceSelections(catalog, source),
          );
          expect(Exit.findDefect(result)).toMatchObject({
            success: disconnected,
          });
          expect(publisher.baselines).toEqual([binding]);
        }
      }
    }),
  );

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
