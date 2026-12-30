import { describe, expect, it } from '@effect/vitest';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  defineAggregate,
  makeQueryDbVersion,
  upgradeModel,
} from '@zerospin/sdk';
import {
  makeAggregate,
  makeService,
  makeSystem,
  makeSystemSpec,
  upgradeActor,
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
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { team } from '../src/zerospin/team.ts';
import { teamV1 } from '../src/zerospin/teamV1.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { appliedAssignments } from './selection/appliedAssignments.ts';
import { directoryPublisherV1 } from './selection/directoryPublisherV1.ts';
import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { exposed } from './selection/exposedProfileV1.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService, users } from './selection/profileServiceV1.ts';
import { profileSystemActorV1 } from './selection/profileSystemActorV1.ts';
import { profile } from './selection/profileV1.ts';
import { teamV3 } from './selection/teamV3.ts';
import { usersV2 } from './selection/usersV2.ts';
import { usersV3 } from './selection/usersV3.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const original = makeSystemSpec({ system });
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

function openPublisher(props: {
  release: IAnyAggregateRelease;
  afterCatchup: () => never;
}) {
  const { release, afterCatchup } = props;
  return Effect.gen(function* () {
    const db = yield* openHarnessDb(
      makeResourceDbConfig({
        models: release.models,
        subscriptions: release.subscriptions,
        otherTables: aggregateSelectionDbConfig.tables,
      }),
    );
    const { recoveryRegistry } = yield* openSelectionAlarms;
    const baselines: {
      binding: ISelectionBinding;
      inputs: readonly ISelectionInput[];
    }[] = [];
    const publisher = { registered: original, baselines };
    const queue = makeSelectionFanoutQueue({
      db,
      recoveryRegistry,
      admitAggregateSelection: delivery => {
        baselines.push(delivery);
        return Effect.succeed(appliedAssignments(delivery));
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
        return afterCatchup();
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
          namespace: 'invitationPublisher',
        };
        const disconnected = new Error('lost catch-up reply');
        const publisher = yield* openPublisher({
          release,
          afterCatchup() {
            // The next deployment must reuse the stream acknowledged before reply loss.
            throw disconnected;
          },
        });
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
          expect(publisher.baselines).toEqual([
            {
              binding,
              inputs: [
                {
                  _tag: 'Initial',
                  sourceIndex: 0,
                  changes: { upserted: [], deleted: [] },
                },
              ],
            },
          ]);
        }
      }
    }),
  );

  it('accepts the inherited Users branch and a repin to the same Team models', () => {
    expect(Schema.is(SystemSpecSchema)(repinned)).toBe(true);
  });

  it('requires a rebuild for a subscribed model version change even when the shape is identical', () => {
    const { invitationPublisher } = invitationSearchV1.subscriptions;
    const first = makeAggregate({
      definition: team,
      version: 2,
      models: { teamInvitation: teamInvitationV1 },
      actors: { invitationPublisher: invitationPublisher.actor },
    });
    const teamInvitation = upgradeModel({
      from: teamInvitationV1,
      version: 2,
      attributes: {},
    });
    const db = makeQueryDbVersion({ models: { teamInvitation } });
    const actor = upgradeActor({
      from: invitationPublisher.actor,
      db,
      exposedModels: { teamInvitation },
      selections: { teamInvitation: db.findMany(teamInvitation) },
    });
    const next = upgradeAggregate({
      rebuildFrom: first,
      version: 3,
      models: { teamInvitation },
      actors: { invitationPublisher: actor },
    });
    const aggregates = { team: { releases: { 2: first, 3: next } } };
    const subscriptions = {
      invitationPublisher: { aggregate: team, version: 3, actor },
    } as const;
    const branch = upgradeService({
      branchFrom: invitationSearchV1,
      version: 2,
      subscriptions,
    });
    const message =
      'Service search@2 must bind the same model names and versions as its branchFrom predecessor';
    expect(() =>
      makeSystem({
        name: 'chatroom',
        aggregates,
        services: {
          search: { releases: { 1: invitationSearchV1, 2: branch } },
        },
      }),
    ).toThrow(message);

    const rebuilt = upgradeService({
      rebuildFrom: invitationSearchV1,
      version: 2,
      subscriptions,
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        name: 'chatroom',
        aggregates,
        services: {
          search: { releases: { 1: invitationSearchV1, 2: rebuilt } },
        },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    const release = spec.services.search!.releases[2]!;
    expect(release.models).toEqual({ teamInvitation: 2 });
    Reflect.deleteProperty(release, 'rebuildFrom');
    Object.assign(release, { branchFrom: 1 });
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      message,
    );
  });

  it('requires a rebuild when a shared Service table would retain rows of another Aggregate', () => {
    expect(() =>
      upgradeService({
        branchFrom: directorySearchV1,
        version: 2,
        subscriptions: {
          directoryPublisher: {
            aggregate: defineAggregate({ name: 'other' }),
            version: 2,
            actor: directoryPublisherV1,
          },
        },
      }),
    ).toThrow(
      'Service subscription directoryPublisher requires rebuildFrom to change Aggregate',
    );
  });

  it('refuses to branch selected rows into owned tables with the same declarations', () => {
    const next = upgradeService({
      branchFrom: directorySearchV1,
      version: 2,
      subscriptions: { directoryPublisher: null },
      models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
    });
    expect(() =>
      makeSystem({
        name: 'chatroom',
        aggregates: { team: { releases: { 2: directoryTeamV2 } } },
        services: { search: { releases: { 1: directorySearchV1, 2: next } } },
      }),
    ).toThrow(
      'Service search@2 requires rebuildFrom to change subscribed models',
    );
  });

  it('requires a rebuild to take ownership of a selected profile in native and portable Aggregates', () => {
    const services = { users: { releases: { 1: profileService } } };
    const branch = upgradeAggregate({
      branchFrom: organization,
      version: 2,
      subscriptions: { memberProfilePublisher: null },
      models: { profile: exposed },
    });
    const mismatch =
      'organization@2 requires rebuildFrom to change subscribed models';
    expect(() =>
      makeSystem({
        name: 'chatroom',
        aggregates: {
          organization: { releases: { 1: organization, 2: branch } },
        },
        services,
      }),
    ).toThrow(`Aggregate ${mismatch}`);

    const rebuilt = upgradeAggregate({
      rebuildFrom: organization,
      version: 2,
      subscriptions: { memberProfilePublisher: null },
      models: { profile: exposed },
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        name: 'chatroom',
        aggregates: {
          organization: { releases: { 1: organization, 2: rebuilt } },
        },
        services,
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    const next = spec.aggregates.organization!.releases[2]!;
    Reflect.deleteProperty(next, 'rebuildFrom');
    Object.assign(next, { branchFrom: 1 });
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      mismatch,
    );
  });

  it('preserves authored System grants when a later release adds a subscription', () => {
    const next = upgradeService({
      rebuildFrom: profileService,
      version: 2,
      subscriptions: {
        directoryPublisher: {
          aggregate: team,
          version: 2,
          actor: directoryPublisherV1,
        },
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
      importSelection_directoryPublisher: 2,
    });
  });

  it('keeps authored grants when removing the initial subscription', () => {
    const first = makeService({
      definition: users,
      version: 1,
      models: { profile },
      actors: { system: profileSystemActorV1 },
      subscriptions: {
        directoryPublisher: {
          aggregate: team,
          version: 2,
          actor: directoryPublisherV1,
        },
      },
    });
    const next = upgradeService({
      rebuildFrom: first,
      version: 2,
      subscriptions: { directoryPublisher: null },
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
      'Missing subscription for importSelection_directoryPublisher',
    );
  });

  it('makes a restored subscription a new subscriber, even for the same source', () => {
    const removed = upgradeService({
      rebuildFrom: directorySearchV1,
      version: 2,
      subscriptions: { directoryPublisher: null },
    });
    const restored = upgradeService({
      rebuildFrom: removed,
      version: 3,
      subscriptions: {
        directoryPublisher: {
          aggregate: team,
          version: 2,
          actor: directoryPublisherV1,
        },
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
    expect(releases?.[1]?.contracts.importSelection_directoryPublisher).toBe(1);
    expect(releases?.[2]?.subscriptions).toBeUndefined();
    expect(releases?.[3]?.contracts.importSelection_directoryPublisher).toBe(3);
  });
});
