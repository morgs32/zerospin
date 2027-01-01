import { assert, describe, expect, it } from '@effect/vitest';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { defineAggregate, defineService } from '@zerospin/sdk';
import {
  makeAggregate,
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
import {
  catchupSelectionReadiness,
  subscribeAggregateSelection,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionEnrollment.ts';
import { selectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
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

import { admittedAssignments } from './selection/admittedAssignments.ts';
import { directoryPublisherV1 } from './selection/directoryPublisherV1.ts';
import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { exposed } from './selection/exposedProfileV1.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { invitationTeamV2 } from './selection/invitationTeamV2.ts';
import { invitationTeamV3 } from './selection/invitationTeamV3.ts';
import { memberProfilePublisherV1 } from './selection/memberProfilePublisherV1.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService, users } from './selection/profileServiceV1.ts';
import { profileServiceV2 } from './selection/profileServiceV2.ts';
import { profile } from './selection/profileV1.ts';
import { saveProfile } from './selection/saveProfileV1.ts';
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

function portableBranchFromRebuild(
  spec: ISystemSpec,
  selectRelease: (
    spec: ISystemSpec,
  ) => { readonly rebuildFrom?: number } | undefined,
) {
  const rebuild: ISystemSpec = JSON.parse(JSON.stringify(spec));
  const branch = structuredClone(rebuild);
  const release = selectRelease(branch);
  assert.isDefined(release?.rebuildFrom);
  Object.assign(release, { branchFrom: release.rebuildFrom });
  Reflect.deleteProperty(release, 'rebuildFrom');
  return {
    portableRebuild: rebuild,
    portableBranch: { ...branch, hash: hashSystemSpec(branch) },
  };
}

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
        otherTables: selectionDbConfig.tables,
      }),
    );
    const { recoveryRegistry } = yield* openSelectionAlarms;
    const entries = new Map<string, string>();
    const kv: SyncKvStorage = {
      get(key) {
        const encoded = entries.get(key);
        return encoded === undefined ? undefined : JSON.parse(encoded);
      },
      put(key, value) {
        entries.set(key, JSON.stringify(value));
      },
      delete: key => entries.delete(key),
      *list<T>({ prefix = '' }: SyncKvListOptions = {}): Generator<
        [string, T]
      > {
        for (const [key, value] of entries) {
          if (key.startsWith(prefix)) yield [key, JSON.parse(value)];
        }
      },
    };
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
        return Effect.succeed(admittedAssignments(delivery));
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
            kv,
            commitWithRecovery: recoveryRegistry.commitWithRecovery,
            activate: async () => {},
            getRelease: () => release,
            readSourceIndex: () => 0,
            getSystemSpec: () => Effect.succeed(publisher.registered),
          }),
        );
        return {
          result: { _tag: 'Success', success: undefined },
          telemetry: { logs: [], spans: [], links: [] },
        };
      },
      async catchupAggregateSelection(key, subscription) {
        const { binding } = subscription;
        const selectedThrough = await Effect.runPromise(
          catchupSelectionReadiness({
            kv,
            binding,
            subscription,
            publisherVersion: key.aggregateVersion,
          }),
        );
        await Effect.runPromise(
          queue.catchup(binding, undefined, selectedThrough),
        );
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
            yield* initializeInstanceSelections({
              system: catalog,
              key: source,
              initializationId: catalog.hash,
              isAggregateEligible: () => true,
              isServiceEligible: () => true,
              authorize: () => Effect.void,
            });
            expect(publisher.baselines).toEqual([]);
            continue;
          }
          const result = yield* Effect.exit(
            initializeInstanceSelections({
              system: catalog,
              key: source,
              initializationId: catalog.hash,
              isAggregateEligible: () => true,
              isServiceEligible: () => true,
              authorize: () => Effect.void,
            }),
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
                  previousEndCommandId: null,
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

  it('accepts an inherited Users branch and a rebuilt repin to the same Team models', () => {
    expect(Schema.is(SystemSpecSchema)(repinned)).toBe(true);
  });

  it('requires a rebuild to repin a Service subscription with the same Actor and models', () => {
    const subscriptions = {
      invitationPublisher: {
        aggregate: team,
        version: 3,
        actor: teamV3.actors.invitationPublisher,
      },
    } as const;
    const message =
      'Service users@3 requires rebuildFrom to change subscriptions';
    const branch = upgradeService({
      branchFrom: usersV2,
      version: 3,
      subscriptions,
    });
    expect(() =>
      makeSystem({
        ...system,
        aggregates,
        services: {
          users: { releases: { 1: usersV1, 2: usersV2, 3: branch } },
        },
      }),
    ).toThrow(message);
    const { portableRebuild, portableBranch } = portableBranchFromRebuild(
      repinned,
      copy => copy.services.users?.releases[3],
    );
    expect(
      Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
    ).toBe(repinned.hash);
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
    ).toThrow(message);
  });

  it('requires a rebuild to repin an Aggregate subscription with the same Actor and models', () => {
    const subscriptions = {
      memberProfilePublisher: {
        service: users,
        version: 2,
        actor: memberProfilePublisherV1,
      },
    } as const;
    const message =
      'Aggregate organization@2 requires rebuildFrom to change subscriptions';
    const branch = upgradeAggregate({
      branchFrom: organization,
      version: 2,
      subscriptions,
    });
    expect(() =>
      makeSystem({
        name: 'chatroom',
        services: {
          users: { releases: { 1: profileService, 2: profileServiceV2 } },
        },
        aggregates: {
          organization: { releases: { 1: organization, 2: branch } },
        },
      }),
    ).toThrow(message);
    const next = upgradeAggregate({
      rebuildFrom: organization,
      version: 2,
      subscriptions,
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        name: 'chatroom',
        services: {
          users: { releases: { 1: profileService, 2: profileServiceV2 } },
        },
        aggregates: {
          organization: { releases: { 1: organization, 2: next } },
        },
      }),
    });
    const { portableRebuild, portableBranch } = portableBranchFromRebuild(
      spec,
      copy => copy.aggregates.organization?.releases[2],
    );
    expect(
      Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
    ).toBe(spec.hash);
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
    ).toThrow(message);
  });

  it('requires a rebuild for a subscribed model version change even when the shape is identical', () => {
    const aggregates = {
      team: { releases: { 2: invitationTeamV2, 3: invitationTeamV3 } },
    };
    const subscriptions = {
      invitationPublisher: {
        aggregate: team,
        version: 3,
        actor: invitationTeamV3.actors.invitationPublisher,
      },
    } as const;
    const branch = upgradeService({
      branchFrom: invitationSearchV1,
      version: 2,
      subscriptions,
    });
    const message =
      'Service search@2 requires rebuildFrom to change subscriptions';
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
    const release = spec.services.search!.releases[2]!;
    expect(release.models).toEqual({ teamInvitation: 2 });
    const { portableRebuild, portableBranch } = portableBranchFromRebuild(
      spec,
      copy => copy.services.search?.releases[2],
    );
    expect(
      Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
    ).toBe(spec.hash);
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
    ).toThrow(message);
  });

  it('requires a rebuild to change the publisher name while keeping the version and Actor', () => {
    const other = defineAggregate({ name: 'other' });
    const publisher = makeAggregate({
      definition: other,
      version: 2,
      models: directoryTeamV2.models,
      actors: { directoryPublisher: directoryPublisherV1 },
    });
    const subscriptions = {
      directoryPublisher: {
        aggregate: other,
        version: 2,
        actor: directoryPublisherV1,
      },
    } as const;
    const base = {
      name: 'chatroom',
      aggregates: {
        team: { releases: { 2: directoryTeamV2 } },
        other: { releases: { 2: publisher } },
      },
    };
    const branch = upgradeService({
      branchFrom: directorySearchV1,
      version: 2,
      subscriptions,
    });
    const message =
      'Service search@2 requires rebuildFrom to change subscriptions';
    expect(() =>
      makeSystem({
        ...base,
        services: { search: { releases: { 1: directorySearchV1, 2: branch } } },
      }),
    ).toThrow(message);
    const rebuilt = upgradeService({
      rebuildFrom: directorySearchV1,
      version: 2,
      subscriptions,
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        ...base,
        services: {
          search: { releases: { 1: directorySearchV1, 2: rebuilt } },
        },
      }),
    });
    const { portableRebuild, portableBranch } = portableBranchFromRebuild(
      spec,
      copy => copy.services.search?.releases[2],
    );
    expect(
      Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
    ).toBe(spec.hash);
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
    ).toThrow(message);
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
    ).toThrow('Service search@2 requires rebuildFrom to change subscriptions');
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
      'Aggregate organization@2 requires rebuildFrom to change subscriptions';
    expect(() =>
      makeSystem({
        name: 'chatroom',
        aggregates: {
          organization: { releases: { 1: organization, 2: branch } },
        },
        services,
      }),
    ).toThrow(mismatch);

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
    const { portableRebuild, portableBranch } = portableBranchFromRebuild(
      spec,
      copy => copy.aggregates.organization?.releases[2],
    );
    expect(
      Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
    ).toBe(spec.hash);
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
    ).toThrow(mismatch);
  });

  describe('changes to the set of Service subscriptions', () => {
    const empty = makeService({
      definition: defineService({ name: 'search' }),
      version: 1,
      models: {},
    });
    const emptyBranch = upgradeService({ branchFrom: empty, version: 2 });
    const subscribedBranch = upgradeService({
      branchFrom: directorySearchV1,
      version: 2,
    });
    const added = {
      directoryPublisher: {
        aggregate: team,
        version: 2,
        actor: directoryPublisherV1,
      },
    } as const;
    const removed = { directoryPublisher: null } as const;
    const without = upgradeService({
      rebuildFrom: directorySearchV1,
      version: 2,
      subscriptions: removed,
    });

    const base = {
      name: 'chatroom',
      aggregates: { team: { releases: { 2: directoryTeamV2 } } },
    };
    type ISearchRelease<VERSION extends number> = IAnyServiceRelease & {
      name: 'search';
      version: VERSION;
    };

    it.each([
      {
        change: 'add',
        retained: { 1: empty, 2: emptyBranch },
        branch: upgradeService({
          branchFrom: emptyBranch,
          version: 3,
          subscriptions: added,
        }),
        rebuild: upgradeService({
          rebuildFrom: emptyBranch,
          version: 3,
          subscriptions: added,
        }),
      },
      {
        change: 'remove',
        retained: { 1: directorySearchV1, 2: subscribedBranch },
        branch: upgradeService({
          branchFrom: subscribedBranch,
          version: 3,
          subscriptions: removed,
        }),
        rebuild: upgradeService({
          rebuildFrom: subscribedBranch,
          version: 3,
          subscriptions: removed,
        }),
      },
      {
        change: 're-add',
        retained: { 1: directorySearchV1, 2: without },
        branch: upgradeService({
          branchFrom: without,
          version: 3,
          subscriptions: added,
        }),
        rebuild: upgradeService({
          rebuildFrom: without,
          version: 3,
          subscriptions: added,
        }),
      },
    ])(
      'requires a rebuild to $change a subscription',
      ({ retained, branch, rebuild }) => {
        const message =
          'Service search@3 requires rebuildFrom to change subscriptions';
        const releases: {
          1: ISearchRelease<1>;
          2: ISearchRelease<2>;
          3: ISearchRelease<3>;
        } = {
          1: retained[1],
          2: retained[2],
          3: branch,
        };
        expect(() =>
          makeSystem({
            ...base,
            services: { search: { releases } },
          }),
        ).toThrow(message);

        const wire = makeSystemSpec({
          system: makeSystem({
            ...base,
            services: {
              search: {
                releases: { 1: releases[1], 2: releases[2], 3: rebuild },
              },
            },
          }),
        });
        const { portableRebuild, portableBranch } = portableBranchFromRebuild(
          wire,
          copy => copy.services.search?.releases[3],
        );
        expect(
          Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
        ).toBe(wire.hash);
        expect(() =>
          Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
        ).toThrow(message);
      },
    );
  });

  describe('changes to the set of Aggregate subscriptions', () => {
    const empty = makeAggregate({
      definition: organization.definition,
      version: 1,
      models: {},
      actors: {},
    });
    const emptyBranch = upgradeAggregate({ branchFrom: empty, version: 2 });
    const added = {
      memberProfilePublisher: {
        service: users,
        version: 1,
        actor: memberProfilePublisherV1,
      },
    } as const;
    const subscribed = makeAggregate({
      definition: organization.definition,
      version: 1,
      models: {},
      actors: {},
      subscriptions: added,
    });
    const subscribedBranch = upgradeAggregate({
      branchFrom: subscribed,
      version: 2,
    });
    const removal = {
      subscriptions: { memberProfilePublisher: null },
    } as const;
    const without = upgradeAggregate({
      rebuildFrom: subscribed,
      version: 2,
      ...removal,
    });

    it.each([
      {
        change: 'add',
        retained: { 1: empty, 2: emptyBranch },
        branch: upgradeAggregate({
          branchFrom: emptyBranch,
          version: 3,
          subscriptions: added,
        }),
        rebuild: upgradeAggregate({
          rebuildFrom: emptyBranch,
          version: 3,
          subscriptions: added,
        }),
      },
      {
        change: 'remove',
        retained: { 1: subscribed, 2: subscribedBranch },
        branch: upgradeAggregate({
          branchFrom: subscribedBranch,
          version: 3,
          ...removal,
        }),
        rebuild: upgradeAggregate({
          rebuildFrom: subscribedBranch,
          version: 3,
          ...removal,
        }),
      },
      {
        change: 're-add',
        retained: { 1: subscribed, 2: without },
        branch: upgradeAggregate({
          branchFrom: without,
          version: 3,
          subscriptions: added,
        }),
        rebuild: upgradeAggregate({
          rebuildFrom: without,
          version: 3,
          subscriptions: added,
        }),
      },
    ])(
      'requires a rebuild to $change a subscription',
      ({ retained, branch, rebuild }) => {
        const base = {
          name: 'chatroom',
          services: { users: { releases: { 1: profileService } } },
        };
        const message = `Aggregate organization@${branch.version} requires rebuildFrom to change subscriptions`;
        const native = {
          ...base,
          aggregates: {
            organization: {
              releases: { ...retained, 3: branch },
            },
          },
        };
        expect(() => makeSystem(native)).toThrow(message);

        const rebuilt = {
          ...base,
          aggregates: {
            organization: {
              releases: { ...retained, 3: rebuild },
            },
          },
        };
        const wire = makeSystemSpec({ system: makeSystem(rebuilt) });
        const { portableRebuild, portableBranch } = portableBranchFromRebuild(
          wire,
          copy => copy.aggregates.organization?.releases[rebuild.version],
        );
        expect(
          Schema.decodeUnknownSync(SystemSpecSchema)(portableRebuild).hash,
        ).toBe(wire.hash);
        expect(() =>
          Schema.decodeUnknownSync(SystemSpecSchema)(portableBranch),
        ).toThrow(message);
      },
    );
  });

  it('accepts an explicitly redeclared subscription with the same exact identity', () => {
    const next = upgradeAggregate({
      branchFrom: organization,
      version: 2,
      subscriptions: {
        memberProfilePublisher: {
          service: users,
          version: 1,
          actor: memberProfilePublisherV1,
        },
      },
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        name: 'chatroom',
        services: { users: { releases: { 1: profileService } } },
        aggregates: {
          organization: { releases: { 1: organization, 2: next } },
        },
      }),
    });
    expect(Schema.is(SystemSpecSchema)(JSON.parse(JSON.stringify(spec)))).toBe(
      true,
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
    expect(releases?.[1]?.trustedContracts).toEqual({ saveProfile: 1 });
    expect(releases?.[2]?.trustedContracts).toEqual({ saveProfile: 1 });
    expect(releases?.[2]?.contracts).toEqual({ saveProfile: 1 });
    expect(
      releases?.[2]?.subscriptions?.directoryPublisher?.contracts
        .startSubscription.version,
    ).toBe(1);
  });

  it('keeps authored grants when removing the initial subscription', () => {
    const first = makeService({
      definition: users,
      version: 1,
      models: { profile },
      contracts: { saveProfile },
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
    expect(releases?.[2]?.trustedContracts).toEqual({ saveProfile: 1 });
  });

  it('rejects a portable subscription missing a private contract', () => {
    const system = makeSystem({
      name: 'chatroom',
      aggregates: { team: { releases: { 2: directoryTeamV2 } } },
      services: { search: { releases: { 1: directorySearchV1 } } },
    });
    const spec = makeSystemSpec({ system });
    Reflect.deleteProperty(
      spec.services.search!.releases[1]!.subscriptions!.directoryPublisher!
        .contracts,
      'endSubscription',
    );
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      'endSubscription',
    );
  });

  it('restores private contracts on a later release without adding authored grants', () => {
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
    expect(releases?.[1]?.contracts).toEqual({});
    expect(
      releases?.[1]?.subscriptions?.directoryPublisher?.contracts
        .startSubscription.version,
    ).toBe(1);
    expect(releases?.[2]?.subscriptions).toBeUndefined();
    expect(releases?.[3]?.contracts).toEqual({});
    expect(
      releases?.[3]?.subscriptions?.directoryPublisher?.contracts
        .startSubscription.version,
    ).toBe(1);
  });
});
