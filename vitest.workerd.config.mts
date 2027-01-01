import { existsSync, globSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cloudflareTest } from '@cloudflare/vitest-plugin';
import type {
  AggregateAgentRepo,
  ServiceAgentRepo,
} from '@zerospin/agent-worker/AgentRepos';
import {
  getOwnerReleaseBindingName,
  getOwnerReleaseWorkerName,
  PREPARE_AGGREGATE_REPLAY_PATH,
  PREPARE_SERVICE_REPLAY_PATH,
  SYSTEM_WORKER_STORAGE_LAYOUT,
  type IOwnerRelease,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import type {
  IAggregateVersionRepoInstance,
  IServiceVersionRepoInstance,
} from '@zerospin/owner-release-worker/VersionRepos';
import { build } from 'esbuild';
import { defineProject } from 'vitest/config';

/* oxlint-disable eslint/no-restricted-imports -- Workerd fixtures use the CLI's production entrypoint and Durable Object binding generators. */
import {
  makeOwnerReleaseEntrypoint,
  readPredecessorRelease,
} from './packages/cli/src/deploy/utils/writeOwnerReleaseEntrypoint.ts';
import { makeDevelopmentAgentEntrypoint } from './packages/cli/src/dev/makeDevelopmentAgentEntrypoint.ts';
import { getOwnerReleaseDurableObjectClassNames } from './packages/cli/src/makeWranglerConfig.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { makeClerkTestSessions } from './packages/system-worker/tests/team-chatroom-http/clerkTestSessions.ts';

declare global {
  namespace Cloudflare {
    // Test bindings expose the concrete classes in their owning Worker.
    interface Env {
      AGGREGATE_AGENT_REPO: DurableObjectNamespace<AggregateAgentRepo>;
      SERVICE_AGENT_REPO: DurableObjectNamespace<ServiceAgentRepo>;
      AGGREGATE_VERSION_REPO: DurableObjectNamespace<IAggregateVersionRepoInstance>;
      SERVICE_VERSION_REPO: DurableObjectNamespace<
        Omit<IServiceVersionRepoInstance, 'executeCommandSubscriber'>
      >;
    }
  }
}

const specPaths = globSync(
  '{packages,examples}/*/{src,tests}/**/*.workerd.spec.ts',
  { exclude: ['**/node_modules/**', '**/dist/**'] },
).toSorted();

const systemWorker = './packages/system-worker/src/SystemWorker.ts';
const agentMain = './packages/agent-worker/src/AgentWorker.ts';
const aggregateOwnerMain =
  './packages/owner-release-worker/src/AggregateReleaseWorker.ts';
const serviceOwnerMain =
  './packages/owner-release-worker/src/ServiceReleaseWorker.ts';

const rootRepos = new Set([
  'SystemRepo',
  'AggregateChain',
  'ServiceChain',
  'AggregateActorChain',
  'AggregateActorCommandArchive',
  'AggregateActorExposedArchive',
  'ServiceActorChain',
  'ServiceActorCommandArchive',
  'ServiceActorExposedArchive',
]);

interface IFixtureRelease {
  retained?: true;
  release: IOwnerRelease;
  source: string;
  exportName: string;
}

interface IFixturePlacement {
  releases: readonly IFixtureRelease[];
  runner: 'system' | 'agent' | IOwnerRelease;
  pauseServiceOriginals?: true;
}

function serviceRelease(
  serviceName: string,
  serviceVersion: number,
  source: string,
  exportName: string,
): IFixtureRelease {
  return { release: { serviceName, serviceVersion }, source, exportName };
}

function aggregateRelease(
  aggregateName: string,
  aggregateVersion: number,
  source: string,
  exportName: string,
): IFixtureRelease {
  return { release: { aggregateName, aggregateVersion }, source, exportName };
}

const agentAccountV1 = aggregateRelease(
  'agent-account',
  1,
  '../declarations/aggregates/agentAccountV1.ts',
  'agentAccountV1',
);
const agentReservationsV1 = serviceRelease(
  'agent-reservations',
  1,
  '../declarations/services/agentReservationsV1.ts',
  'agentReservationsV1',
);
const sharedAccountV1 = aggregateRelease(
  'account',
  1,
  '../declarations/aggregates/accountV1.ts',
  'accountV1',
);
const sharedReservationsV1 = serviceRelease(
  'reservations',
  1,
  '../declarations/services/reservationsV1.ts',
  'reservationsV1',
);
const dispatcherV1 = serviceRelease(
  'dispatcher',
  1,
  '../declarations/services/dispatcherV1.ts',
  'dispatcherV1',
);

const shoppingActivationUser = aggregateRelease(
  'user',
  1,
  'userV1.ts',
  'userV1',
);
const shoppingActivationMarketplace = serviceRelease(
  'marketplace',
  1,
  'marketplaceV1.ts',
  'marketplaceV1',
);
const shoppingActivationReleases = [
  shoppingActivationUser,
  shoppingActivationMarketplace,
];

const nativeAccount = aggregateRelease(
  'account',
  1,
  'accountV1.ts',
  'accountV1',
);
const nativeReservations = serviceRelease(
  'reservations',
  1,
  'reservationsV1.ts',
  'reservationsV1',
);
const nativeReleases = [
  nativeAccount,
  aggregateRelease('account', 2, 'accountV2.ts', 'accountV2'),
  aggregateRelease('mailbox', 1, 'mailboxV1.ts', 'mailboxV1'),
  aggregateRelease('mailbox', 2, 'mailboxV2.ts', 'mailboxV2'),
  aggregateRelease('organization', 1, 'organizationV1.ts', 'organizationV1'),
  aggregateRelease('organization', 2, 'organizationV2.ts', 'organizationV2'),
  nativeReservations,
  agentAccountV1,
  agentReservationsV1,
];
const adapterAccountV1 = aggregateRelease(
  'account',
  1,
  'accountV1.ts',
  'accountV1',
);
const adapterAccountV2 = aggregateRelease(
  'account',
  2,
  'accountV2.ts',
  'accountV2',
);
const gameV1 = aggregateRelease(
  'game',
  1,
  '../../../../examples/tic-tac-toe/src/gameAggregateReleaseV1.ts',
  'aggregateRelease',
);
const gameV2 = aggregateRelease(
  'game',
  2,
  '../../../../examples/tic-tac-toe/src/gameAggregateReleaseV2.ts',
  'gameReleaseV2',
);
const gameV3 = aggregateRelease(
  'game',
  3,
  '../../../../examples/tic-tac-toe/src/gameAggregateReleaseV3.ts',
  'gameReleaseV3',
);
const aggregateAdapterReleases = [
  adapterAccountV1,
  adapterAccountV2,
  gameV1,
  gameV2,
  gameV3,
];
const aggregateTimeRelease = (version: number) =>
  aggregateRelease(
    'account',
    version,
    `accountV${version}.ts`,
    'accountV' + version,
  );
const aggregateTimeReleases = [1, 2, 3, 4, 5, 6, 7].map(aggregateTimeRelease);
const retirementAccountV1 = aggregateRelease(
  'account',
  1,
  '../aggregate-time/accountV1.ts',
  'accountV1',
);
const retirementReleases = [
  retirementAccountV1,
  aggregateRelease('account', 2, '../aggregate-time/accountV2.ts', 'accountV2'),
];

const queryRelease = serviceRelease(
  'reservations',
  1,
  'reservationsV1.ts',
  'reservationsV1',
);
const materializationRelease = serviceRelease(
  'reservations',
  1,
  '../declarations/services/reservationWorkV1.ts',
  'reservationWorkV1',
);
const replayParallelRelease = serviceRelease(
  'reservations',
  2,
  'reservationsV2.ts',
  'reservationsV2',
);
const replayOriginalRelease = serviceRelease(
  'reservations',
  1,
  'reservationsV1.ts',
  'reservationsV1',
);
const replayReleases = [replayOriginalRelease, replayParallelRelease];
const serviceReplayLifecycleV1 = serviceRelease(
  'reservations',
  1,
  resolve('packages/system-worker/tests/service-replay/reservationsV1.ts'),
  'reservationsV1',
);
const serviceReplayLifecycleReleases = [
  { ...serviceReplayLifecycleV1, retained: true },
  { ...replayParallelRelease, retained: true },
  serviceRelease('reservations', 3, 'reservationsV3.ts', 'reservationsV3'),
  serviceRelease('reservations', 4, 'reservationsV4.ts', 'reservationsV4'),
] satisfies readonly IFixtureRelease[];
const lifecycleService = serviceRelease(
  'reservations',
  1,
  'reservationsV1.ts',
  'reservationsV1',
);
const lifecycleReleases = [
  sharedAccountV1,
  lifecycleService,
  agentAccountV1,
  serviceRelease('reservations', 2, 'reservationsV2.ts', 'reservationsV2'),
  agentReservationsV1,
  dispatcherV1,
];

const serviceAdapterV2 = serviceRelease(
  'reservations',
  2,
  'reservationsV2.ts',
  'reservationsV2',
);
const serviceAdapterReleases = [sharedReservationsV1, serviceAdapterV2];
const publicationReleases = [
  queryRelease,
  serviceRelease('reservations', 2, 'reservationsV2.ts', 'reservationsV2'),
];
const externalDeliveryUsers = serviceRelease(
  'users',
  1,
  'usersV1.ts',
  'usersV1',
);
const externalDeliveryReleases = [
  ...publicationReleases,
  externalDeliveryUsers,
];

const subscriberHistoryV1 = serviceRelease(
  'reservations',
  1,
  'reservationsV1.ts',
  'reservationsV1',
);
const subscriberHistoryV2 = serviceRelease(
  'reservations',
  2,
  'reservationsV2.ts',
  'reservationsV2',
);
const subscriberHistoryReleases = [subscriberHistoryV1, subscriberHistoryV2];
const projectionReleases = [
  aggregateRelease('account', 1, 'accountV1.ts', 'accountV1'),
  sharedReservationsV1,
];
const splitAgentReleases = [
  agentReservationsV1,
  serviceRelease(
    'agent-reservations',
    2,
    'agentReservationsV2.ts',
    'agentReservationsV2',
  ),
];
const aggregateAgentReleases = [
  agentAccountV1,
  aggregateRelease('agent-account', 2, 'agentAccountV2.ts', 'agentAccountV2'),
];
const teamIdentityReleases = [
  aggregateRelease('room', 1, 'roomV1.ts', 'roomV1'),
  aggregateRelease('room', 2, 'roomV2.ts', 'roomV2'),
  aggregateRelease('team', 2, 'teamV2.ts', 'teamV2'),
  aggregateRelease('user', 1, 'userV1.ts', 'userV1'),
];
const teamHttp = resolve('packages/system-worker/tests/team-chatroom-http');
const chatroom = resolve('examples/team-chatroom/src/zerospin');
const teamHttpReleases = [
  aggregateRelease('team', 1, join(teamHttp, 'system.ts'), 'teamV1'),
  aggregateRelease('team', 2, join(chatroom, 'teamV2.ts'), 'teamV2'),
  aggregateRelease('user', 1, join(teamHttp, 'system.ts'), 'userV1'),
  serviceRelease('users', 1, join(chatroom, 'usersV1.ts'), 'usersV1'),
];
const directoryReadinessReleases = [
  ...teamHttpReleases,
  serviceRelease(
    'search',
    1,
    join(teamHttp, 'directory-recovery/searchV1.ts'),
    'searchV1',
  ),
];
const profileFixtures = resolve('examples/team-chatroom/tests/selection');
const profileReleases = [
  aggregateRelease(
    'organization',
    1,
    join(profileFixtures, 'organizationV1.ts'),
    'organization',
  ),
  serviceRelease(
    'users',
    1,
    join(profileFixtures, 'profileServiceV1.ts'),
    'profileService',
  ),
];
const selectionFaults = JSON.stringify(
  join(teamHttp, 'selectionReplyFaults.ts'),
);
const independentSelectionReleases = [
  aggregateRelease(
    'organization',
    1,
    '../selection/organizationV1.ts',
    'organization',
  ),
  aggregateRelease(
    'organization',
    2,
    '../subscription-retirement/organizationV2.ts',
    'organizationV2',
  ),
  aggregateRelease('team', 2, './teamV2.ts', 'teamV2'),
  serviceRelease('users', 1, './usersV1.ts', 'usersV1'),
  serviceRelease('users', 2, './usersV2.ts', 'usersV2'),
];
const fixturePlacements: Readonly<
  Record<string, IFixturePlacement | undefined>
> = {
  'email-worker': {
    releases: [aggregateRelease('mailbox', 1, 'mailboxV1.ts', 'mailboxV1')],
    runner: 'system',
  },
  'team-chatroom-identity': {
    releases: teamIdentityReleases,
    runner: 'system',
  },
  'team-chatroom-recovery': {
    releases: teamIdentityReleases,
    runner: { aggregateName: 'team', aggregateVersion: 2 },
  },
  'team-chatroom-http': {
    releases: teamHttpReleases,
    runner: 'system',
  },
  'team-digest': {
    releases: [
      ...teamHttpReleases,
      aggregateRelease('team', 3, './teamV3.ts', 'teamV3'),
      aggregateRelease('team', 4, './teamV4.ts', 'teamV4'),
      serviceRelease(
        'digest-service',
        1,
        './digestServiceV1.ts',
        'digestServiceV1',
      ),
    ],
    runner: 'system',
  },
  'member-activation': {
    releases: [
      ...teamHttpReleases,
      aggregateRelease('team', 3, './teamV3.ts', 'teamV3'),
    ],
    runner: 'system',
  },
  'invitation-retirement': {
    releases: teamHttpReleases,
    runner: 'system',
  },
  'directory-recovery': {
    releases: [
      ...teamHttpReleases,
      serviceRelease('search', 1, './searchV1.ts', 'searchV1'),
    ],
    runner: { aggregateName: 'team', aggregateVersion: 2 },
  },
  'selection-continuity': {
    releases: [
      aggregateRelease(
        'organization',
        1,
        '../selection/organizationV1.ts',
        'organization',
      ),
      aggregateRelease(
        'organization',
        2,
        '../selection/rebuiltOrganizationV2.ts',
        'rebuiltOrganizationV2',
      ),
      aggregateRelease(
        'organization',
        3,
        '../selection/rebuiltOrganizationV3.ts',
        'rebuiltOrganizationV3',
      ),
      aggregateRelease(
        'organization',
        7,
        './organizationV7.ts',
        'organizationV7',
      ),
      aggregateRelease(
        'team',
        2,
        '../selection-independent/teamV2.ts',
        'teamV2',
      ),
      serviceRelease(
        'users',
        1,
        '../selection-independent/usersV1.ts',
        'usersV1',
      ),
      serviceRelease('users', 2, './usersV2.ts', 'usersV2'),
      serviceRelease('users', 3, './usersV3.ts', 'usersV3'),
    ],
    runner: 'system',
  },
  'selection-independent-aggregate': {
    releases: independentSelectionReleases,
    runner: { aggregateName: 'organization', aggregateVersion: 2 },
  },
  'selection-independent-service': {
    releases: independentSelectionReleases,
    runner: { serviceName: 'users', serviceVersion: 2 },
  },
  'selection-readiness-paired': {
    releases: directoryReadinessReleases,
    runner: { aggregateName: 'team', aggregateVersion: 2 },
  },
  'selection-readiness-enrollment': {
    releases: directoryReadinessReleases,
    runner: 'system',
  },
  'selection-hosted-aggregate': {
    releases: [
      {
        ...aggregateRelease(
          'organization',
          1,
          './organizationV1.ts',
          'organization',
        ),
        retained: true,
      },
      aggregateRelease(
        'organization',
        2,
        './organizationV2.ts',
        'organizationV2',
      ),
      {
        ...aggregateRelease(
          'team',
          2,
          '../selection-independent/teamV2.ts',
          'teamV2',
        ),
        retained: true,
      },
      {
        ...serviceRelease(
          'users',
          1,
          '../selection-independent/usersV1.ts',
          'usersV1',
        ),
        retained: true,
      },
      {
        ...serviceRelease(
          'users',
          2,
          '../selection-independent/usersV2.ts',
          'usersV2',
        ),
        retained: true,
      },
    ],
    runner: 'system',
  },
  'selection-hosted-service': {
    releases: [
      {
        ...aggregateRelease(
          'team',
          2,
          '../selection-independent/teamV2.ts',
          'teamV2',
        ),
        retained: true,
      },
      {
        ...serviceRelease(
          'users',
          1,
          '../selection-independent/usersV1.ts',
          'usersV1',
        ),
        retained: true,
      },
      serviceRelease(
        'users',
        2,
        '../selection-independent/usersV2.ts',
        'usersV2',
      ),
    ],
    runner: 'system',
  },
  'selection-initialization': {
    releases: independentSelectionReleases,
    runner: 'system',
  },
  'selection-readiness-publisher': {
    releases: independentSelectionReleases,
    runner: { serviceName: 'users', serviceVersion: 1 },
  },
  'profile-recovery': {
    releases: profileReleases,
    runner: { serviceName: 'users', serviceVersion: 1 },
  },
  'native-system-api': { releases: nativeReleases, runner: 'system' },
  'native-system-api-colocated': { releases: [], runner: 'system' },
  'native-system-api-aggregate': {
    releases: nativeReleases,
    runner: nativeAccount.release,
  },
  'native-system-api-service': {
    releases: nativeReleases,
    runner: nativeReservations.release,
  },
  'aggregate-adapter-failures': {
    releases: aggregateAdapterReleases,
    runner: 'system',
  },
  'aggregate-adapter-account-v1': {
    releases: aggregateAdapterReleases,
    runner: adapterAccountV1.release,
  },
  'aggregate-adapter-account-v2': {
    releases: aggregateAdapterReleases,
    runner: adapterAccountV2.release,
  },
  'aggregate-adapter-game-replay': {
    releases: aggregateAdapterReleases,
    runner: gameV2.release,
  },
  'aggregate-adapter-game-finished': {
    releases: aggregateAdapterReleases,
    runner: gameV3.release,
  },
  'resource-changes': {
    releases: [aggregateRelease('account', 1, 'accountV1.ts', 'accountV1')],
    runner: { aggregateName: 'account', aggregateVersion: 1 },
  },
  'aggregate-history-fanout': {
    releases: [sharedAccountV1],
    runner: sharedAccountV1.release,
  },
  'aggregate-history-fanout-root': {
    releases: [sharedAccountV1],
    runner: 'system',
  },
  'service-time': {
    releases: publicationReleases,
    runner: queryRelease.release,
  },
  'service-time-replay-clock': {
    releases: publicationReleases,
    runner: publicationReleases[1]!.release,
  },
  'aggregate-time': { releases: aggregateTimeReleases, runner: 'system' },
  'aggregate-time-v2': {
    releases: aggregateTimeReleases,
    runner: aggregateTimeRelease(2).release,
  },
  'aggregate-time-v3': {
    releases: aggregateTimeReleases,
    runner: aggregateTimeRelease(3).release,
  },
  'aggregate-time-v4': {
    releases: aggregateTimeReleases,
    runner: aggregateTimeRelease(4).release,
  },
  'aggregate-time-v5': {
    releases: aggregateTimeReleases,
    runner: aggregateTimeRelease(5).release,
  },
  'aggregate-time-v6': {
    releases: aggregateTimeReleases,
    runner: aggregateTimeRelease(6).release,
  },
  'service-queries': {
    releases: publicationReleases,
    runner: queryRelease.release,
  },
  'alarm-registries': {
    releases: [dispatcherV1],
    runner: dispatcherV1.release,
  },
  'agent-node-service': { releases: splitAgentReleases, runner: 'agent' },
  'agent-node-service-split': {
    releases: splitAgentReleases,
    runner: 'system',
  },
  'agent-node-aggregate': { releases: aggregateAgentReleases, runner: 'agent' },
  'service-scheduled-admission': {
    releases: [
      serviceRelease('reservations', 1, 'reservationsV1.ts', 'reservationsV1'),
      serviceRelease('reservations', 2, 'reservationsV2.ts', 'reservationsV2'),
    ],
    runner: 'system',
  },
  'service-projections': {
    releases: projectionReleases,
    runner: sharedReservationsV1.release,
  },
  'service-adapter-failures': {
    releases: serviceAdapterReleases,
    runner: serviceAdapterV2.release,
  },
  'service-adapter-failures-v1': {
    releases: serviceAdapterReleases,
    runner: sharedReservationsV1.release,
  },
  'service-replay': {
    releases: replayReleases,
    runner: replayOriginalRelease.release,
  },
  'service-replay-historical': {
    releases: replayReleases,
    runner: replayParallelRelease.release,
  },
  'shopping-owner-wide-activation': {
    releases: shoppingActivationReleases,
    runner: 'system',
  },
  'shopping-owner-wide-activation-service': {
    releases: shoppingActivationReleases,
    runner: shoppingActivationMarketplace.release,
  },
  'service-replay-lifecycle': {
    releases: serviceReplayLifecycleReleases,
    runner: serviceReplayLifecycleV1.release,
  },
  'service-materialization': {
    releases: [materializationRelease],
    runner: materializationRelease.release,
  },
  'service-publication': {
    releases: [{ ...queryRelease, retained: true }, publicationReleases[1]!],
    runner: 'system',
    pauseServiceOriginals: true,
  },
  'service-publication-v1': {
    releases: publicationReleases,
    runner: queryRelease.release,
  },
  'service-actor-connections': {
    releases: publicationReleases,
    runner: queryRelease.release,
  },
  'service-actor-prefix': {
    releases: [queryRelease],
    runner: queryRelease.release,
  },
  'service-history-subscribers': {
    releases: subscriberHistoryReleases,
    runner: subscriberHistoryV1.release,
  },
  'service-history-subscribers-v2': {
    releases: subscriberHistoryReleases,
    runner: subscriberHistoryV2.release,
  },
  'service-history-fanout': {
    releases: [sharedReservationsV1],
    runner: sharedReservationsV1.release,
  },
  'chain-command-delivery': {
    releases: [
      aggregateRelease('account', 1, 'accountV1.ts', 'accountV1'),
      aggregateRelease('account', 2, 'accountV2.ts', 'accountV2'),
      serviceRelease('dispatcher', 1, 'dispatcherV1.ts', 'dispatcherV1'),
      serviceRelease('reservations', 2, 'reservationsV2.ts', 'reservationsV2'),
      aggregateRelease(
        'user',
        1,
        '../../../../examples/shopping/src/zerospin/aggregates/user/userAggregateReleaseV1.ts',
        'userAggregateReleaseV1',
      ),
      serviceRelease(
        'marketplace',
        1,
        '../../../../examples/shopping/src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts',
        'marketplaceServiceReleaseV1',
      ),
    ],
    runner: 'system',
  },
  'repo-lifecycle': { releases: lifecycleReleases, runner: 'system' },
  'selection-readiness': {
    releases: [
      ...profileReleases,
      aggregateRelease(
        'organization',
        2,
        './organizationV2.ts',
        'organizationV2',
      ),
    ],
    runner: 'system',
  },
  'subscription-retirement': {
    releases: [
      ...profileReleases,
      aggregateRelease(
        'organization',
        2,
        './organizationV2.ts',
        'organizationV2',
      ),
    ],
    runner: 'system',
  },
  'retire-release-dependencies': {
    releases: lifecycleReleases,
    runner: 'system',
  },
  'retire-recorded-command': {
    releases: [
      serviceRelease('dispatcher', 2, 'dispatcherV2.ts', 'dispatcherV2'),
      sharedReservationsV1,
    ],
    runner: 'system',
  },
  'retire-release-registrations': {
    releases: retirementReleases,
    runner: 'system',
  },
  'retire-release-reads': {
    releases: retirementReleases,
    runner: retirementAccountV1.release,
  },
  'repo-lifecycle-aggregate': {
    releases: lifecycleReleases,
    runner: sharedAccountV1.release,
  },
  'repo-lifecycle-service': {
    releases: lifecycleReleases,
    runner: lifecycleService.release,
  },
  'service-command-admission': {
    releases: [
      sharedReservationsV1,
      serviceRelease('audit', 1, 'auditV1.ts', 'auditV1'),
    ],
    runner: 'system',
  },
  'retained-command-admission': {
    releases: [
      ...retirementReleases.map(source => ({
        ...source,
        retained: true as const,
      })),
      aggregateRelease('account', 3, 'accountV3.ts', 'accountV3'),
      { ...sharedReservationsV1, retained: true },
      serviceRelease(
        'reservations',
        2,
        '../chain-command-delivery/reservationsV2.ts',
        'reservationsV2',
      ),
    ],
    runner: 'system',
  },
  'service-external-settlement': {
    releases: [sharedReservationsV1],
    runner: 'system',
  },
  'service-external-delivery': {
    releases: externalDeliveryReleases,
    runner: 'system',
  },
  'service-external-delivery-payment': {
    releases: [
      serviceRelease('marketplace', 1, 'marketplaceV1.ts', 'marketplaceV1'),
      serviceRelease('marketplace', 2, 'marketplaceV2.ts', 'marketplaceV2'),
    ],
    runner: 'system',
  },
  'service-external-delivery-disconnect': {
    releases: externalDeliveryReleases,
    runner: 'system',
  },
};

const workerOptions = {
  compatibilityDate: '2026-10-19',
  compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
  bindings: {
    ZEROSPIN_ENVIRONMENT: 'dev',
    ZEROSPIN_PUBLISHABLE_KEY: 'pk_dev',
    ZEROSPIN_SECRET_KEY: 'sk_dev',
  },
  durableObjects: {
    AGGREGATE_ACTOR_CHAIN: {
      className: 'AggregateActorChain',
      useSQLite: true,
    },
    AGGREGATE_ACTOR_COMMAND_ARCHIVE: {
      className: 'AggregateActorCommandArchive',
      useSQLite: true,
    },
    AGGREGATE_ACTOR_EXPOSED_ARCHIVE: {
      className: 'AggregateActorExposedArchive',
      useSQLite: true,
    },
    SERVICE_ACTOR_CHAIN: {
      className: 'ServiceActorChain',
      useSQLite: true,
    },
    SERVICE_ACTOR_COMMAND_ARCHIVE: {
      className: 'ServiceActorCommandArchive',
      useSQLite: true,
    },
    SERVICE_ACTOR_EXPOSED_ARCHIVE: {
      className: 'ServiceActorExposedArchive',
      useSQLite: true,
    },
    AGGREGATE_CHAIN: { className: 'AggregateChain', useSQLite: true },
    AGGREGATE_ACTOR_VERSION_REPO: {
      className: 'AggregateActorVersionRepo',
      useSQLite: true,
    },
    AGGREGATE_VERSION_REPO: {
      className: 'AggregateVersionRepo',
      useSQLite: true,
    },
    AGGREGATE_VERSION_CHAIN: {
      className: 'AggregateVersionChain',
      useSQLite: true,
    },
    AGGREGATE_VERSION_ARCHIVE: {
      className: 'AggregateVersionArchive',
      useSQLite: true,
    },
    SERVICE_AGENT_REPO: {
      className: 'ServiceAgentRepo',
      useSQLite: true,
    },
    AGGREGATE_AGENT_REPO: {
      className: 'AggregateAgentRepo',
      useSQLite: true,
    },
    SYSTEM_REPO: { className: 'SystemRepo', useSQLite: true },
    SERVICE_CHAIN: { className: 'ServiceChain', useSQLite: true },
    SERVICE_VERSION_REPO: {
      className: 'ServiceVersionRepo',
      useSQLite: true,
    },
    SERVICE_VERSION_CHAIN: {
      className: 'ServiceVersionChain',
      useSQLite: true,
    },
    SERVICE_VERSION_ARCHIVE: {
      className: 'ServiceVersionArchive',
      useSQLite: true,
    },
    SERVICE_ACTOR_VERSION_REPO: {
      className: 'ServiceActorVersionRepo',
      useSQLite: true,
    },
  },
};

type IRepoBinding = {
  className: string;
  useSQLite: boolean;
  scriptName?: string;
};

const projectVariants: Readonly<Record<string, readonly string[] | undefined>> =
  {
    'agent-node-service': ['agent-node-service-split'],
    'aggregate-adapter-failures': [
      'aggregate-adapter-failures-pinned',
      'aggregate-adapter-failures-pinned-rebuild',
      'aggregate-adapter-account-v1',
      'aggregate-adapter-account-v2',
      'aggregate-adapter-game-replay',
      'aggregate-adapter-game-finished',
    ],
    'aggregate-history-fanout': ['aggregate-history-fanout-root'],
    'aggregate-time': [
      'aggregate-time-v2',
      'aggregate-time-v3',
      'aggregate-time-v4',
      'aggregate-time-v5',
      'aggregate-time-v6',
    ],
    'shopping-owner-wide-activation': [
      'shopping-owner-wide-activation-service',
    ],
    'native-system-api': [
      'native-system-api-colocated',
      'native-system-api-aggregate',
      'native-system-api-service',
    ],
    'repo-lifecycle': ['repo-lifecycle-aggregate', 'repo-lifecycle-service'],
    'service-adapter-failures': ['service-adapter-failures-v1'],
    'service-external-delivery': [
      'service-external-delivery-disconnect',
      'service-external-delivery-pinned',
      'service-external-delivery-pinned-branch',
    ],
    'service-history-subscribers': ['service-history-subscribers-v2'],
    'service-publication': ['service-publication-v1'],
    'service-replay': ['service-replay-historical'],
    'service-time': ['service-time-replay-clock'],
  };

const testOwner = process.env.ZEROSPIN_TEST_OWNER;
export const workerdProjects = specPaths.flatMap(specPath => {
  if (testOwner && !specPath.startsWith(testOwner + '/')) return [];
  const name = basename(specPath, '.workerd.spec.ts');
  const projects = [name, ...(projectVariants[name] ?? [])];
  return projects.map(project => workerdProject(specPath, project, projects));
});

/** Run the same Team release Workers behind a real browser-facing Gateway. */
export async function teamBrowserWorkers() {
  const project = 'team-chatroom-identity';
  const configPath =
    'packages/system-worker/tests/team-chatroom-identity/system.ts';
  const { setup, miniflare } = await makeFixturePlacement(
    configPath,
    project,
    fixturePlacements[project]!,
  );
  const { workers, ...root } = miniflare;
  const script = await bundleTestWorker(
    {
      contents: [
        setup,
        "export { InstanceRouter, AggregateChain, ServiceChain, SystemRepo, AggregateActorChain, AggregateActorCommandArchive, AggregateActorExposedArchive, ServiceActorChain, ServiceActorCommandArchive, ServiceActorExposedArchive } from './packages/system-worker/src/SystemWorker.ts';",
        "export { TeamBrowserWorker as default } from './packages/system-worker/tests/team-chatroom-identity/TeamBrowserWorker.ts';",
      ].join('\n'),
    },
    configPath,
  );
  return [{ ...root, name: runnerName(project), script }, ...workers];
}

function workerdProject(specPath: string, name: string, projects: string[]) {
  const configPath = join(dirname(specPath), 'system.ts');
  if (!existsSync(configPath)) {
    throw new Error(`Missing Workerd System: ${configPath}`);
  }
  const placement = fixturePlacements[name];
  const pinnedAggregate =
    name === 'aggregate-adapter-failures-pinned' ||
    name === 'aggregate-adapter-failures-pinned-rebuild';
  const pinnedService =
    name === 'service-external-delivery-pinned' ||
    name === 'service-external-delivery-pinned-branch';
  if (placement === undefined && !pinnedAggregate && !pinnedService) {
    throw new Error('Missing Workerd owner placement for ' + name);
  }
  const runner = placement?.runner ?? 'system';
  const workerMain = resolve(
    runner === 'system'
      ? systemWorker
      : runner === 'agent'
        ? agentMain
        : 'aggregateName' in runner
          ? aggregateOwnerMain
          : serviceOwnerMain,
  );
  let setup = '';
  return defineProject({
    resolve: {
      alias: [
        {
          find: 'config',
          replacement: fileURLToPath(
            new URL(`./${configPath}`, import.meta.url),
          ),
        },
        {
          // Use the same module identity as the declaration schema's relative import.
          find: /^@zerospin\/core\/agent\/(make(?:Aggregate|Service)AgentRelease)$/,
          replacement: fileURLToPath(
            new URL('./packages/core/src/agent/$1.ts', import.meta.url),
          ),
        },
        {
          find: /^@zerospin\/core\/(.*)$/,
          replacement: fileURLToPath(
            new URL('./packages/core/src/$1', import.meta.url),
          ),
        },
        {
          // The runner and Workerd assertions share the same class prototypes.
          find: /^@zerospin\/(agent-worker|owner-release-worker)\/(.*)$/,
          replacement: fileURLToPath(
            new URL('./packages/$1/src/$2.ts', import.meta.url),
          ),
        },
        ...['shapes', 'error', 'logger'].map(name => ({
          find: `@zerospin/${name}`,
          replacement: fileURLToPath(
            new URL(`./packages/${name}/src/index.ts`, import.meta.url),
          ),
        })),
      ],
    },
    plugins: [
      {
        name: 'zerospin-workerd-entrypoint',
        transform(source, id) {
          if (id !== workerMain) return;
          const bindings =
            runner === 'agent'
              ? makeDevelopmentAgentEntrypoint(undefined, resolve(configPath))
              : '';
          return [source, bindings, setup].join('\n');
        },
      },
      cloudflareTest(async () => {
        const fixture =
          placement !== undefined
            ? await makeFixturePlacement(configPath, name, placement)
            : pinnedAggregate
              ? await pinnedAggregateWorkers(configPath, name)
              : await pinnedServiceWorkers(configPath, name);
        setup = fixture.setup;
        return { main: workerMain, miniflare: fixture.miniflare };
      }),
    ],
    test: {
      name: `workerd/${name}`,
      // Fetch modules individually: the pool expands Vitest's warm graph into one WebSocket frame.
      fsModuleCache: false,
      include: [specPath],
      provide: { workerd: { name, projects } },
    },
  });
}

function selectNamespaces(predicate: (className: string) => boolean) {
  return Object.fromEntries(
    Object.entries(workerOptions.durableObjects).filter(([, binding]) =>
      predicate(binding.className),
    ),
  );
}

function bindNamespaces(
  namespaces: Record<string, IRepoBinding>,
  scriptName: string,
) {
  return Object.fromEntries(
    Object.entries(namespaces).map(([name, binding]) => [
      name,
      { ...binding, scriptName },
    ]),
  );
}

// Mirror the deployment grants. Only the System Worker can open Actor Archives.
function bindSystemRepos(scriptName: string, release?: IOwnerRelease) {
  const actorChain =
    release === undefined
      ? undefined
      : 'aggregateName' in release
        ? 'AggregateActorChain'
        : 'ServiceActorChain';
  return bindNamespaces(
    selectNamespaces(
      name =>
        name === 'SystemRepo' ||
        name === 'AggregateChain' ||
        name === 'ServiceChain' ||
        name === actorChain,
    ),
    scriptName,
  );
}

function runnerName(project: string) {
  return 'vitest-plugin-runner-workerd_' + project;
}

async function makeFixturePlacement(
  configPath: string,
  project: string,
  { releases, runner, pauseServiceOriginals }: IFixturePlacement,
) {
  const { compatibilityDate, compatibilityFlags, bindings } = workerOptions;
  const common = { compatibilityDate, compatibilityFlags, modules: true };
  const rootNamespaces = selectNamespaces(className =>
    rootRepos.has(className),
  );
  const runnerWorker = runnerName(project);
  const systemName = runner === 'system' ? runnerWorker : 'test-system';
  const { host: system, systemSpec: spec } =
    await compileFixtureSystem(configPath);
  const olderSpec = releases.some(source => source.retained)
    ? (await compileFixtureSystem(configPath, 'pinnedOlderConfig')).systemSpec
    : undefined;
  const releasesWithHosts = releases.map(source => ({
    ...source,
    host: system,
    spec: source.retained && olderSpec ? olderSpec : spec,
    binding: getOwnerReleaseBindingName(source.release),
  }));
  const agentName =
    Object.keys(spec.aggregateAgents).length ||
    Object.keys(spec.serviceAgents).length
      ? runner === 'agent'
        ? runnerWorker
        : 'test-agent'
      : undefined;
  const agentNamespaces = selectNamespaces(className =>
    className.includes('Agent'),
  );
  const runnerRelease =
    typeof runner === 'object' ? getOwnerReleaseBindingName(runner) : undefined;
  const owners = releasesWithHosts.map(owner => ({
    ...owner,
    name:
      owner.binding === runnerRelease
        ? runnerWorker
        : getOwnerReleaseWorkerName('test-system', owner.release),
    sourcePath: resolve(dirname(configPath), owner.source),
  }));
  const ownerBindings = Object.fromEntries(
    owners.map(({ binding, name }) => [binding, name]),
  );
  const aggregateRestoreOwner =
    project === 'aggregate-time'
      ? ownerBindings[
          getOwnerReleaseBindingName(aggregateTimeRelease(1).release)
        ]
      : undefined;
  const ownerReleases = owners.map(owner => ({
    release: owner.release,
    versionId: owner.name,
    specHash: owner.spec.hash,
  }));
  const servingSpec =
    project === 'service-replay-lifecycle' ? (olderSpec ?? spec) : spec;
  const snapshot = JSON.stringify({ spec: servingSpec, ownerReleases });
  const fileSessions =
    project === 'team-chatroom-http' || project === 'member-activation'
      ? makeClerkTestSessions()
      : undefined;
  const teamFiles =
    fileSessions !== undefined || project === 'team-chatroom-identity';
  const timedTeam =
    project === 'team-chatroom-identity'
      ? owners.find(
          ({ release }) =>
            'aggregateName' in release && release.aggregateName === 'team',
        )
      : undefined;
  const instrumentedAgent =
    project === 'agent-node-aggregate' || project === 'agent-node-service';
  const setupServingSystem = [
    "import { configureServingSystemSpec as configureFixtureSnapshot } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';",
    "import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';",
    `const fixture = ${snapshot}; configureFixtureSnapshot(JSON.stringify({ ...fixture, ownerReleases: fixture.ownerReleases.map(pin => ({ ...pin, systemId: getInstanceSystemId() })) }));`,
  ].join('\n');
  // Separate Miniflare storage isolates the long disconnect case's idle release archives.
  const externalDelivery =
    project === 'service-external-delivery' ||
    project === 'service-external-delivery-disconnect';
  const fixtureBuckets =
    pauseServiceOriginals ||
    externalDelivery ||
    project === 'service-external-delivery-payment'
      ? ['BUCKET', 'PINNED_PROVIDER']
      : ['BUCKET'];
  const externalDeliveryTestWorkers = resolve(
    dirname(configPath),
    'externalDeliveryTestWorkers.ts',
  );
  const externalDeliveryOlder = externalDelivery
    ? owners.find(
        ({ release }) =>
          'serviceName' in release &&
          release.serviceName === 'reservations' &&
          release.serviceVersion === 1,
      )
    : undefined;
  const externalDeliveryNewer = externalDelivery
    ? owners.find(
        ({ release }) =>
          'serviceName' in release &&
          release.serviceName === 'reservations' &&
          release.serviceVersion === 2,
      )
    : undefined;
  if (externalDelivery && (!externalDeliveryOlder || !externalDeliveryNewer)) {
    throw new Error('Expected two Service releases for external delivery.');
  }
  const hostedServiceSelection = project === 'selection-hosted-service';
  const hostedSelectionConsumer =
    project === 'selection-hosted-aggregate' || hostedServiceSelection
      ? owners.find(({ release }) =>
          hostedServiceSelection
            ? 'serviceName' in release &&
              release.serviceName === 'users' &&
              release.serviceVersion === 2
            : 'aggregateName' in release &&
              release.aggregateName === 'organization' &&
              release.aggregateVersion === 2,
        )
      : undefined;
  const selectionPublisher =
    hostedSelectionConsumer &&
    (hostedServiceSelection
      ? {
          name: getOwnerReleaseWorkerName('test-system', {
            aggregateName: 'team',
            aggregateVersion: 2,
          }),
          namespaces: {
            HOSTED_SELECTION_TEAM_PUBLISHER:
              workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
          },
        }
      : {
          name: getOwnerReleaseWorkerName('test-system', {
            serviceName: 'users',
            serviceVersion: 1,
          }),
          namespaces: {
            HOSTED_SELECTION_USERS_PUBLISHER:
              workerOptions.durableObjects.SERVICE_VERSION_REPO,
          },
        });
  const hostedSelectionNamespace = hostedServiceSelection
    ? 'SERVICE_VERSION_REPO'
    : 'AGGREGATE_VERSION_REPO';
  const hostedSelectionBinding = hostedServiceSelection
    ? 'HOSTED_SELECTION_SERVICE_CONSUMER'
    : 'HOSTED_SELECTION_CONSUMER';
  const hostedSelectionClass = hostedServiceSelection
    ? 'HostedSelectionServiceRepo'
    : 'HostedSelectionAggregateRepo';
  const rootOptions = {
    ...common,
    bindings: {
      ...bindings,
      ...(hostedSelectionConsumer && {
        ZEROSPIN_HOSTED_DEPLOYMENT_KEY: 'selection-hosted-workerd',
      }),
      ...(fileSessions && {
        ...fileSessions.clerk,
        TEST_CLERK_SESSIONS: fileSessions.sessions,
      }),
      // The dispatcher in these continuation tests is an ordinary single-build Service.
      ...(project === 'chain-command-delivery'
        ? { ZEROSPIN_HOSTED_SERVICE_BUILDS: true }
        : {}),

      ZEROSPIN_STORAGE_LAYOUT: SYSTEM_WORKER_STORAGE_LAYOUT,
      ZEROSPIN_SYSTEM_NAME: system.systemName,
      ZEROSPIN_SYSTEM_SPEC_HASH: servingSpec.hash,
      ZEROSPIN_VERSION_METADATA: { id: systemName },
    },
    durableObjects: {
      ...rootNamespaces,
      ...(hostedSelectionConsumer && {
        [hostedSelectionBinding]: {
          ...workerOptions.durableObjects[hostedSelectionNamespace],
          className: hostedSelectionClass,
          scriptName: hostedSelectionConsumer.name,
        },
      }),
      ...(selectionPublisher &&
        bindNamespaces(selectionPublisher.namespaces, selectionPublisher.name)),
      ...(project === 'member-activation' &&
        bindNamespaces(
          {
            TEAM_MEMBER_ACTOR_REPO:
              workerOptions.durableObjects.AGGREGATE_ACTOR_VERSION_REPO,
          },
          getOwnerReleaseWorkerName('test-system', {
            aggregateName: 'team',
            aggregateVersion: 2,
          }),
        )),
      ...(project === 'member-activation' &&
        bindNamespaces(
          {
            TEAM_BRANCH_ACTOR_REPO:
              workerOptions.durableObjects.AGGREGATE_ACTOR_VERSION_REPO,
          },
          getOwnerReleaseWorkerName('test-system', {
            aggregateName: 'team',
            aggregateVersion: 3,
          }),
        )),
      ...(aggregateRestoreOwner === undefined
        ? {}
        : {
            AGGREGATE_TIME_RESTORE_REPO: {
              ...workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
              className: 'RestoredAggregateTimeRepo',
              scriptName: aggregateRestoreOwner,
            },
          }),
      ...(externalDeliveryOlder !== undefined
        ? {
            EXTERNAL_DELIVERY_V1_REPO: {
              ...workerOptions.durableObjects.SERVICE_VERSION_REPO,
              className: 'ExternalDeliveryRepo',
              scriptName: externalDeliveryOlder.name,
            },
          }
        : {}),
      ...(project === 'service-publication'
        ? bindNamespaces(
            {
              CUTOVER_SERVICE_VERSION_CHAIN:
                workerOptions.durableObjects.SERVICE_VERSION_CHAIN,
            },
            getOwnerReleaseWorkerName(
              'test-system',
              publicationReleases[1]!.release,
            ),
          )
        : {}),
      ...(agentName === undefined
        ? {}
        : bindNamespaces(agentNamespaces, agentName)),
    },
    serviceBindings: {
      ...ownerBindings,
      ...(selectionPublisher && {
        SELECTION_CLOCK: {
          name: selectionPublisher.name,
          entrypoint: 'SelectionClock',
        },
      }),
      ...(timedTeam
        ? {
            TEAM_CLOCK: { name: timedTeam.name, entrypoint: 'TeamClock' },
          }
        : {}),
      ...(externalDeliveryOlder && externalDeliveryNewer
        ? {
            EXTERNAL_DELIVERY_V1_CONTROL: {
              name: externalDeliveryOlder.name,
              entrypoint: 'ExternalDeliveryControls',
            },
            EXTERNAL_DELIVERY_V2_CONTROL: {
              name: externalDeliveryNewer.name,
              entrypoint: 'ExternalDeliveryControls',
            },
          }
        : {}),
    },
    r2Buckets: teamFiles ? ['BUCKET', 'PUBLIC_FILES'] : fixtureBuckets,
  };
  if (project === 'native-system-api-colocated') {
    return {
      setup: "export * from '../tests/native-system-api/colocated.ts';",
      miniflare: {
        ...rootOptions,
        durableObjects: workerOptions.durableObjects,
        workers: [],
      },
    };
  }
  const agentOptions =
    agentName === undefined
      ? undefined
      : {
          ...common,
          bindings,
          durableObjects: {
            ...agentNamespaces,
            ...bindSystemRepos(systemName),
            // Fault injection and manual alarm ticks are test-only operations.
            ...(project === 'agent-node-service'
              ? {
                  ...bindNamespaces(
                    {
                      AGENT_TEST_SERVICE_HISTORY:
                        workerOptions.durableObjects.SERVICE_VERSION_CHAIN,
                    },
                    getOwnerReleaseWorkerName(
                      'test-system',
                      splitAgentReleases[0]!.release,
                    ),
                  ),
                  ...bindNamespaces(
                    {
                      AGENT_TEST_SERVICE_HISTORY_V2:
                        workerOptions.durableObjects.SERVICE_VERSION_CHAIN,
                      AGENT_TEST_SERVICE_ACTOR_V2:
                        workerOptions.durableObjects.SERVICE_ACTOR_VERSION_REPO,
                    },
                    getOwnerReleaseWorkerName(
                      'test-system',
                      splitAgentReleases[1]!.release,
                    ),
                  ),
                }
              : project === 'agent-node-aggregate'
                ? {
                    ...bindNamespaces(
                      {
                        AGENT_TEST_AGGREGATE_HISTORY:
                          workerOptions.durableObjects.AGGREGATE_VERSION_CHAIN,
                      },
                      getOwnerReleaseWorkerName(
                        'test-system',
                        aggregateAgentReleases[0]!.release,
                      ),
                    ),
                    ...bindNamespaces(
                      {
                        AGENT_TEST_AGGREGATE_HISTORY_V2:
                          workerOptions.durableObjects.AGGREGATE_VERSION_CHAIN,
                        AGENT_TEST_AGGREGATE_ACTOR_V2:
                          workerOptions.durableObjects
                            .AGGREGATE_ACTOR_VERSION_REPO,
                      },
                      getOwnerReleaseWorkerName(
                        'test-system',
                        aggregateAgentReleases[1]!.release,
                      ),
                    ),
                  }
                : {}),
            ...(instrumentedAgent
              ? bindNamespaces(
                  {
                    AGENT_TEST_SYSTEM_REPO:
                      workerOptions.durableObjects.SYSTEM_REPO,
                  },
                  systemName,
                )
              : {}),
          },
          serviceBindings: {
            ...ownerBindings,
          },
          r2Buckets: ['BUCKET'],
        };
  function ownerOptions(owner: (typeof owners)[number]) {
    const predecessor = readPredecessorRelease(owner.spec, owner.release);
    const predecessorBinding =
      predecessor === undefined
        ? undefined
        : getOwnerReleaseBindingName(predecessor);
    const predecessorName =
      predecessorBinding === undefined
        ? undefined
        : ownerBindings[predecessorBinding];
    if (predecessorBinding !== undefined && predecessorName === undefined) {
      throw new Error('Missing fixture predecessor for ' + owner.binding);
    }
    const releaseClasses = new Set(
      getOwnerReleaseDurableObjectClassNames(owner.release),
    );
    return {
      ...common,
      bindings: {
        ...bindings,

        ZEROSPIN_SYSTEM_NAME: system.systemName,
        ZEROSPIN_SYSTEM_SPEC_HASH: owner.spec.hash,
        ...fileSessions?.clerk,
        ZEROSPIN_OWNER_RELEASE: owner.release,
        ZEROSPIN_VERSION_METADATA: { id: owner.name },
      },
      durableObjects: {
        ...selectNamespaces(className => releaseClasses.has(className)),
        ...(project === 'service-materialization'
          ? {
              MATERIALIZATION_TEST_REPO:
                workerOptions.durableObjects.SERVICE_VERSION_REPO,
            }
          : {}),
        ...bindSystemRepos(systemName, owner.release),
        ...(agentName === undefined
          ? {}
          : bindNamespaces(agentNamespaces, agentName)),
      },
      serviceBindings: {
        ...(predecessorBinding === undefined || predecessorName === undefined
          ? {}
          : { [predecessorBinding]: predecessorName }),
        INSTANCE_ROUTER: {
          name: systemName,
          entrypoint: 'InstanceRouter',
          props: owner.release,
        },
      },
      r2Buckets:
        teamFiles && 'aggregateName' in owner.release
          ? ['BUCKET', 'PUBLIC_FILES']
          : fixtureBuckets,
    };
  }

  const companionOwners = await Promise.all(
    owners
      .filter(owner => owner.name !== runnerWorker)
      .map(async owner => {
        let contents = makeOwnerReleaseEntrypoint({
          frameworkMain: resolve(
            'aggregateName' in owner.release
              ? aggregateOwnerMain
              : serviceOwnerMain,
          ),
          source: {
            modulePath: owner.sourcePath,
            exportName: owner.exportName,
          },
          release: owner.release,
          host: owner.host,
        });
        if (owner.name === selectionPublisher?.name) {
          contents += `
            import { SelectionClock, observePublisherAlarm } from ${JSON.stringify(resolve(dirname(configPath), '../selection-hosted/SelectionClock.ts'))};
            observePublisherAlarm(${hostedServiceSelection ? 'AggregateVersionRepo' : 'ServiceVersionRepo'}.prototype);
            export { SelectionClock };
          `;
        }
        if (owner === timedTeam) {
          contents += `\nexport { TeamClock } from ${JSON.stringify(resolve(dirname(configPath), 'TeamClock.ts'))};`;
        }
        if (owner.name === aggregateRestoreOwner) {
          contents += `
            export class RestoredAggregateTimeRepo extends AggregateVersionRepo {}
            export class AggregateTimeOriginalRepo extends AggregateVersionRepo {
              async deliverCommands(commands) {
                const reply = await super.deliverCommands(commands);
                if (
                  this.key.aggregateId === 'acc_actor_trace' &&
                  reply.result._tag === 'Success' &&
                  reply.result.success[0]?.origin === 'direct' &&
                  'actorName' in reply.result.success[0] &&
                  reply.result.success[0]?.commandName === 'reserveBatch' &&
                  !this.ctx.storage.kv.get('trace-lost-original-reply')
                ) {
                  this.ctx.storage.kv.put('trace-lost-original-reply', true);
                  return {
                    ...reply,
                    result: {
                      _tag: 'Failure',
                      failure: {
                        _tag: 'ZerospinError',
                        code: 'outbox-delivery-unavailable',
                        message: 'Lost the original Aggregate execution reply',
                        status: null,
                        extra: null,
                      },
                    },
                  };
                }
                return reply;
              }
            }
          `;
        }
        const options = ownerOptions(owner);
        if (owner === hostedSelectionConsumer) {
          Object.assign(options.durableObjects, {
            [hostedSelectionNamespace]: {
              ...workerOptions.durableObjects[hostedSelectionNamespace],
              className: hostedSelectionClass,
            },
          });
          contents += `\nexport { ${hostedSelectionClass} } from ${JSON.stringify(resolve(dirname(configPath), '../selection-hosted/hostedSelectionTestRepo.ts'))};`;
        }
        if (owner.name === aggregateRestoreOwner) {
          Object.assign(options.durableObjects, {
            AGGREGATE_VERSION_REPO: {
              ...workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
              className: 'AggregateTimeOriginalRepo',
            },
            AGGREGATE_TIME_RESTORE_REPO: {
              ...workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
              className: 'RestoredAggregateTimeRepo',
            },
          });
        }
        const holdUsernameReply =
          project === 'service-external-delivery-disconnect' &&
          'serviceName' in owner.release &&
          owner.release.serviceName === 'users' &&
          owner.release.serviceVersion === 1;
        if (owner === externalDeliveryOlder || holdUsernameReply) {
          Object.assign(options.durableObjects, {
            SERVICE_VERSION_REPO: {
              ...workerOptions.durableObjects.SERVICE_VERSION_REPO,
              className: holdUsernameReply
                ? 'HeldUsernameReplyRepo'
                : 'ExternalDeliveryRepo',
            },
          });
        }
        if (holdUsernameReply) {
          contents += `\nexport { HeldUsernameReplyRepo } from ${JSON.stringify(externalDeliveryTestWorkers)};`;
        }
        const gameWriter =
          project === 'aggregate-adapter-game-replay' &&
          'aggregateName' in owner.release &&
          owner.release.aggregateName === 'game' &&
          owner.release.aggregateVersion === 3;
        if (gameWriter) {
          Object.assign(options.durableObjects, {
            AGGREGATE_VERSION_REPO: {
              ...workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
              className: 'GameReplayWriter',
            },
          });
        }
        return {
          ...options,
          name: owner.name,
          script: await bundleTestWorker(
            {
              contents: gameWriter
                ? `${contents}\nexport { GameReplayWriter } from ${JSON.stringify(resolve(dirname(configPath), 'gameReplayWriter.ts'))};`
                : owner === externalDeliveryOlder ||
                    owner === externalDeliveryNewer
                  ? contents +
                    '\n' +
                    `export { ExternalDeliveryControls${owner === externalDeliveryOlder ? ', ExternalDeliveryRepo' : ''} } from ${JSON.stringify(externalDeliveryTestWorkers)};`
                  : contents,
            },
            configPath,
            undefined,
            {
              ...(instrumentedAgent
                ? {
                    agentOwner:
                      'aggregateName' in owner.release
                        ? 'Aggregate'
                        : 'Service',
                  }
                : {}),
              ...(project === 'team-digest' &&
              'aggregateName' in owner.release &&
              owner.release.aggregateName === 'team' &&
              owner.release.aggregateVersion === 3
                ? { pauseTeamDigestOriginals: true }
                : {}),
              ...(pauseServiceOriginals
                ? {
                    withOwnerFaults: true,
                    pauseServiceOriginals: true,
                  }
                : {}),
              ...(project === 'service-actor-connections' &&
              'serviceVersion' in owner.release &&
              owner.release.serviceVersion === 2
                ? {
                    serviceInitializerBarrier: resolve(
                      dirname(configPath),
                      'actorConnectionTestWorkers.ts',
                    ),
                  }
                : {}),
              ...(project === 'service-replay'
                ? { observeServiceReplayFrom: owner.sourcePath }
                : {}),
            },
          ),
        };
      }),
  );
  const companionAgent =
    agentOptions === undefined || agentName === undefined || runner === 'agent'
      ? []
      : [
          {
            ...agentOptions,
            name: agentName,
            script: await bundleTestWorker(
              {
                contents: makeDevelopmentAgentEntrypoint(
                  resolve(agentMain),
                  resolve(configPath),
                ),
              },
              configPath,
            ),
          },
        ];
  if (runner === 'system') {
    if (project === 'email-worker') {
      const email = {
        ...common,
        name: 'inbound-email',
        outboundService: systemName,
        script: await bundleTestWorker(
          resolve(dirname(configPath), 'EmailWorker.ts'),
          configPath,
        ),
      };
      return {
        setup: setupServingSystem,
        miniflare: {
          ...rootOptions,
          serviceBindings: {
            ...rootOptions.serviceBindings,
            EMAIL_WORKER: email.name,
          },
          workers: [...companionOwners, email],
        },
      };
    }
    return {
      setup: setupServingSystem,
      miniflare: {
        ...rootOptions,
        workers: [...companionOwners, ...companionAgent],
      },
    };
  }
  const selectionRecovery =
    project === 'directory-recovery' ||
    project === 'profile-recovery' ||
    project === 'selection-independent-aggregate' ||
    project === 'selection-independent-service' ||
    project === 'selection-readiness-publisher' ||
    project === 'selection-readiness-paired';
  const actorConnectionWorkers = resolve(
    dirname(configPath),
    'actorConnectionTestWorkers.ts',
  );
  const systemScript = await bundleTestWorker(
    {
      contents: [
        setupServingSystem,
        `export { InstanceRouter, AggregateActorChain, AggregateActorCommandArchive, AggregateActorExposedArchive, ServiceActorChain, ServiceActorCommandArchive, ServiceActorExposedArchive } from ${JSON.stringify(resolve(systemWorker))};`,
        project === 'aggregate-time-v2'
          ? aggregateTimeRootFixture()
          : `export { default } from ${JSON.stringify(resolve(systemWorker))};`,
        instrumentedAgent
          ? agentFixtureCatalog(ownerReleases, project === 'agent-node-service')
          : selectionRecovery
            ? `export { SelectionSystemRepo as SystemRepo } from ${selectionFaults};`
            : project === 'service-actor-connections'
              ? `export { ActorConnectionTestSystemRepo as SystemRepo } from ${JSON.stringify(actorConnectionWorkers)};`
              : project === 'service-replay-lifecycle'
                ? serviceReplayLifecycleCatalog(ownerReleases)
                : `export { SystemRepo } from ${JSON.stringify(resolve(systemWorker))};`,
        project === 'profile-recovery'
          ? `export { ProfileAggregateChain as AggregateChain } from ${selectionFaults};`
          : project === 'agent-node-aggregate'
            ? aggregateAgentRootFaults()
            : project === 'aggregate-time-v2'
              ? ''
              : `export { AggregateChain } from ${JSON.stringify(resolve(systemWorker))};`,
        project === 'directory-recovery'
          ? `export { DirectoryServiceChain as ServiceChain } from ${selectionFaults};`
          : project === 'agent-node-service'
            ? serviceAgentRootFaults()
            : project === 'service-actor-connections'
              ? `export { ActorConnectionTestServiceChain as ServiceChain } from ${JSON.stringify(actorConnectionWorkers)};`
              : project === 'service-materialization'
                ? `
                import { ServiceChain as OwnerChain } from ${JSON.stringify(resolve(systemWorker))};
                export class ServiceChain extends OwnerChain {
                  async getServiceCommand(props) {
                    await this.env.BUCKET.put('service-materialization/command-read', String(props.serviceIndex));
                    return super.getServiceCommand(props);
                  }
                }
              `
                : `export { ServiceChain } from ${JSON.stringify(resolve(systemWorker))};`,
      ].join('\n'),
    },
    configPath,
  );
  const workers = [
    ...companionOwners,
    ...companionAgent,
    { ...rootOptions, name: systemName, script: systemScript },
  ];
  if (runner === 'agent') {
    if (agentOptions === undefined) {
      throw new Error('Expected an Agent fixture.');
    }
    return { setup: '', miniflare: { ...agentOptions, workers } };
  }

  const owner = owners.find(owner => owner.name === runnerWorker);
  if (owner === undefined) throw new Error('Missing instrumented release.');
  const options = ownerOptions(owner);
  if (project === 'team-chatroom-recovery') {
    // Restore the same Aggregate key in fresh SQLite storage without clearing the original.
    Object.assign(options.durableObjects, {
      TEAM_RESTORE_REPO: {
        ...workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
        className: 'RestoredTeamRepo',
      },
    });
  }
  if (project === 'service-replay-lifecycle') {
    Object.assign(options.serviceBindings, ownerBindings);
    // Reconstruct V1 against its retained history in a second, empty Repo.
    Object.assign(options.durableObjects, {
      SERVICE_REPLAY_LIFECYCLE_CATALOG: {
        ...workerOptions.durableObjects.SYSTEM_REPO,
        scriptName: systemName,
      },
      SERVICE_RECONSTRUCTED_REPO: {
        ...workerOptions.durableObjects.SERVICE_VERSION_REPO,
        className: 'ReconstructedServiceRepo',
      },
    });
  }
  if (project === 'aggregate-time-v2') {
    Object.assign(options.serviceBindings, {
      AGGREGATE_TIME_SYSTEM: systemName,
    });
    Object.assign(
      options.durableObjects,
      bindNamespaces(
        {
          AGGREGATE_TIME_CHAIN: workerOptions.durableObjects.AGGREGATE_CHAIN,
        },
        systemName,
      ),
      bindNamespaces(
        {
          AGGREGATE_TIME_V1_HISTORY:
            workerOptions.durableObjects.AGGREGATE_VERSION_CHAIN,
        },
        getOwnerReleaseWorkerName(
          'test-system',
          aggregateTimeRelease(1).release,
        ),
      ),
    );
  }
  if (project === 'native-system-api-aggregate') {
    Object.assign(
      options.durableObjects,
      bindNamespaces(
        {
          NATIVE_TEST_SYSTEM_REPO: workerOptions.durableObjects.SYSTEM_REPO,
        },
        systemName,
      ),
    );
  }
  if (
    selectionRecovery ||
    project === 'service-queries' ||
    project === 'service-replay-historical'
  ) {
    // The runner reads both source and destination releases from one Worker.
    Object.assign(options.serviceBindings, ownerBindings);
  }
  if (project === 'service-replay') {
    const parallelWorker =
      ownerBindings[getOwnerReleaseBindingName(replayParallelRelease.release)];
    if (parallelWorker === undefined) {
      throw new Error('Missing parallel Service replay Worker.');
    }
    Object.assign(options.serviceBindings, {
      REPLAY_PARALLEL_RELEASE: parallelWorker,
    });
  }
  if (project === 'service-time') {
    const replayWorker =
      ownerBindings[
        getOwnerReleaseBindingName(publicationReleases[1]!.release)
      ];
    if (replayWorker === undefined) {
      throw new Error('Missing timed Service replay Worker.');
    }
    Object.assign(
      options.durableObjects,
      bindNamespaces(
        {
          TIMED_REPLAY_REPO: workerOptions.durableObjects.SERVICE_VERSION_REPO,
          TIMED_REPLAY_HISTORY:
            workerOptions.durableObjects.SERVICE_VERSION_CHAIN,
        },
        replayWorker,
      ),
    );
  }
  if (project === 'service-actor-connections') {
    Object.assign(options.serviceBindings, { CONNECTIONS_SYSTEM: systemName });
    Object.assign(options.durableObjects, {
      ACTOR_CONNECTION_TEST_SYSTEM_REPO: {
        ...workerOptions.durableObjects.SYSTEM_REPO,
        scriptName: systemName,
      },
    });
  }
  if (project === 'aggregate-adapter-game-replay') {
    const writer = ownerBindings[getOwnerReleaseBindingName(gameV3.release)];
    if (writer === undefined) throw new Error('Missing Game replay writer.');
    Object.assign(options.durableObjects, {
      GAME_REPLAY_WRITER: {
        ...workerOptions.durableObjects.AGGREGATE_VERSION_REPO,
        className: 'GameReplayWriter',
        scriptName: writer,
      },
    });
  }
  const family = 'aggregateName' in owner.release ? 'Aggregate' : 'Service';
  const releaseClasses = getOwnerReleaseDurableObjectClassNames(owner.release);
  return {
    setup: [
      "import 'config';",
      "import { env as ownerEnvironment } from 'cloudflare:workers';",
      `import { ${owner.exportName} as fixtureRelease } from ${JSON.stringify(owner.sourcePath)};`,
      `const { ${family}ReleaseWorker: FixtureReleaseWorker } = make${family}ReleaseWorker(fixtureRelease, { ...${JSON.stringify(owner.host)}, systemSpecHash: ownerEnvironment.ZEROSPIN_SYSTEM_SPEC_HASH });`,
      'export default FixtureReleaseWorker;',
      ...(project === 'team-chatroom-recovery'
        ? ['export class RestoredTeamRepo extends AggregateVersionRepo {}']
        : []),
      ...(project === 'service-replay-lifecycle'
        ? [
            'export class ReconstructedServiceRepo extends ServiceVersionRepo {}',
          ]
        : []),
      ...(project === 'service-replay'
        ? [
            'class PausedEnqueueRepo extends ServiceVersionRepo { async enqueueInvocation() { throw new Error("Pause replay fixture assignment"); } }',
            'export { PausedEnqueueRepo as ServiceVersionRepo };',
            `export { ${releaseClasses.filter(name => name !== 'ServiceVersionRepo').join(', ')} };`,
          ]
        : [`export { ${releaseClasses.join(', ')} };`]),
    ].join('\n'),
    miniflare: { ...options, workers },
  };
}

function serviceReplayLifecycleCatalog(
  ownerReleases: readonly Omit<IOwnerReleaseIdentity, 'systemId'>[],
) {
  return `
    import { env as fixtureEnv, withEnv } from 'cloudflare:workers';
    import { SystemRepo as Catalog } from ${JSON.stringify(resolve(systemWorker))};
    const fixtureOwnerReleases = ${JSON.stringify(ownerReleases)};
    export class SystemRepo extends Catalog {
      async selectLifecycleSystem(spec) {
        const accepted = await super.registerSystemSpec({ spec });
        if (accepted.result._tag === 'Success') {
          withEnv({ ...fixtureEnv, ZEROSPIN_SYSTEM_SPEC_HASH: spec.hash }, () => {
            configureFixtureSnapshot(JSON.stringify({ spec, ownerReleases: fixtureOwnerReleases.map(pin => ({ ...pin, systemId: getInstanceSystemId() })) }));
          });
        }
        return accepted;
      }
    }
  `;
}

function agentFixtureCatalog(
  ownerReleases: readonly Omit<IOwnerReleaseIdentity, 'systemId'>[],
  observeServiceAgentRegistration: boolean,
) {
  return `
    import { env as fixtureEnv, withEnv } from 'cloudflare:workers';
    import { SystemRepo as Catalog } from ${JSON.stringify(resolve(systemWorker))};
    const fixtureOwnerReleases = ${JSON.stringify(ownerReleases)};
    export class SystemRepo extends Catalog {
      getRecoveryAlarm() { return this.ctx.storage.getAlarm(); }
      async acceptFixtureSystemSpec(spec) {
        const accepted = await super.registerSystemSpec({ spec });
        if (accepted.result._tag === 'Success') {
          const bindings = { ...fixtureEnv, ZEROSPIN_SYSTEM_SPEC_HASH: spec.hash };
          withEnv(bindings, () => {
            configureFixtureSnapshot(JSON.stringify({ spec, ownerReleases: fixtureOwnerReleases.map(pin => ({ ...pin, systemId: getInstanceSystemId() })) }));
          });
        }
        return accepted;
      }

      async alarm() {
        // Tests that drive SystemRepo.onAlarm explicitly own the dispatch order.
        if (await fixtureEnv.BUCKET.head('agent-test/manual-catalog-alarms')) return;
        return super.alarm();
      }

      ${
        observeServiceAgentRegistration
          ? `
        async registerRepo(props) {
          if (props.registration.repoType === 'ServiceAgentRepo') {
            const key = 'service-agent-test/registration/' + crypto.randomUUID();
            await fixtureEnv.BUCKET.put(key, JSON.stringify(props));
          }
          return super.registerRepo(props);
        }
      `
          : `
        async getAggregateAgentInstallationsForStartup(aggregateName, aggregateId) {
          const selected = await super.getAggregateAgentInstallationsForStartup(aggregateName, aggregateId);
          const control = 'agent-test/observe-startup';
          if (await fixtureEnv.BUCKET.head(control)) {
            await fixtureEnv.BUCKET.put(control + '/' + aggregateId, JSON.stringify(selected));
          }
          return selected;
        }
      `
      }
    }
  `;
}

// Exercise the real Chain before altering or withholding its acknowledgement.
function agentAdmissionReply(prefix: string) {
  return `
        if (result.result._tag !== 'Success') return result;
        if (mode === 'hold') {
          await env.BUCKET.put('${prefix}/admitted', JSON.stringify(result.result.success));
          while (await env.BUCKET.head('${prefix}/admission-fault')) {
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          return result;
        }
        if (mode === 'after') throw new Error('admission acknowledgement interrupted');
        if (!mode) return result;
        if (mode === 'previous') {
          result.result.success = await (await env.BUCKET.get('${prefix}/valid-reply')).json();
          return result;
        }
        const progress = result.result.success;
        await env.BUCKET.put('${prefix}/valid-reply', JSON.stringify(progress));
        if (mode === 'wrong-version') progress.agentVersion += 1;
        if (mode === 'short-checkpoint') progress.acknowledgedPushIndex = input.pushIndex - 1;
        if (mode === 'malformed') result.result.success = null;
        if (mode === 'fractional') progress.acknowledgedPushIndex += 0.5;
        if (mode === 'unexpected-field') progress.unexpected = true;
        return result;
  `;
}

function agentRetirementFaults(prefix: string) {
  return `
      async retireAgentVersion(input) {
        const hold = 'agent-test/hold-retirement';
        if (await env.BUCKET.head(hold)) {
          await env.BUCKET.put('agent-test/retiring', JSON.stringify(input));
          while (await env.BUCKET.head(hold)) {
            await new Promise(resolve => setTimeout(resolve, 20));
          }
        }
        const result = await super.retireAgentVersion(input);
        await env.BUCKET.put('${prefix}/retirement/' + crypto.randomUUID(), JSON.stringify(input));
        const fault = '${prefix}/lose-retirement-reply';
        if (result.result._tag === 'Success' && await env.BUCKET.head(fault)) {
          await env.BUCKET.delete(fault);
          throw new Error('lost retirement acknowledgement');
        }
        return result;
      }
  `;
}

function serviceAgentRootFaults() {
  return `
    import { env } from 'cloudflare:workers';
    import { ServiceChain as OwnerChain } from ${JSON.stringify(resolve(systemWorker))};
    export class ServiceChain extends OwnerChain {
      ${agentRetirementFaults('service-agent-test')}
      async activateAgentVersion(input) {
        if (await env.BUCKET.head('agent-test/forbid-activation')) throw new Error('Repeated activation');
        const result = await super.activateAgentVersion(input);
        if (input.agentVersion === 2 && await env.BUCKET.head('service-agent-test/lose-activation-reply')) {
          throw new Error('activation acknowledgement interrupted');
        }
        return result;
      }
      async admitFromServiceAgentNode(input) {
        const key = 'service-agent-test/admission/' + crypto.randomUUID();
        await env.BUCKET.put(key, JSON.stringify(input));
        const fault = await env.BUCKET.get('service-agent-test/admission-fault');
        const mode = await fault?.text();
        if (mode === 'before') throw new Error('admission unavailable');
        const result = await super.admitFromServiceAgentNode(input);
        ${agentAdmissionReply('service-agent-test')}
      }
    }
  `;
}

function aggregateTimeRootFixture() {
  return `
    import { env } from 'cloudflare:workers';
    import * as Effect from 'effect/Effect';
    import SystemWorker, { AggregateChain as OwnerChain } from ${JSON.stringify(resolve(systemWorker))};
    import { appendAggregateCommand } from '@zerospin/system-worker/AggregateChain/appendAggregateCommand';
    import { listPinnedOwnerReleases, runWorkerPromise } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
    export default class extends SystemWorker {
      selectAggregateTimeSpec(spec) {
        env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
        configureFixtureSnapshot(JSON.stringify({ spec, ownerReleases: listPinnedOwnerReleases() }));
      }
    }
    export class AggregateChain extends OwnerChain {
      async stageAggregateTimePrefix(command) {
        const admitted = this.db.transaction(tx => Effect.runSync(appendAggregateCommand(tx, command)));
        await this.ctx.storage.deleteAlarm();
        return admitted.id;
      }

      async enrollAggregateTimeReleases() {
        await runWorkerPromise(this.onRepoStartup());
      }
    }
  `;
}

function aggregateAgentRootFaults() {
  return `
    import { env } from 'cloudflare:workers';
    import { AggregateChain as OwnerChain } from ${JSON.stringify(resolve(systemWorker))};
    export class AggregateChain extends OwnerChain {
      async admitFromAggregateAgentNode(input) {
        await env.BUCKET.put('aggregate-agent-test/admission/' + crypto.randomUUID(), JSON.stringify(input));
        const mode = await (await env.BUCKET.get('aggregate-agent-test/admission-fault'))?.text();
        if (mode === 'before') throw new Error('admission unavailable');
        const result = await super.admitFromAggregateAgentNode(input);
        ${agentAdmissionReply('aggregate-agent-test')}
      }

      async activateAgentVersion(input) {
        if (await env.BUCKET.head('agent-test/forbid-activation')) throw new Error('Repeated activation');
        if (input.agentVersion === 2 && await env.BUCKET.head('aggregate-agent-test/before-activation/' + this.key.aggregateId))
          throw new Error('activation interrupted before commit');
        const result = await super.activateAgentVersion(input);
        if (input.agentVersion === 2 && result.result._tag === 'Success') {
          await env.BUCKET.put('aggregate-agent-test/activation/' + crypto.randomUUID(), this.key.aggregateId);
        }
        if (await env.BUCKET.head('aggregate-agent-test/lose-activation-reply/' + this.key.aggregateId))
          throw new Error('activation acknowledgement interrupted');
        return result;
      }
      ${agentRetirementFaults('aggregate-agent-test')}
    }
  `;
}

async function pinnedAggregateWorkers(configPath: string, project: string) {
  const stable = runnerName(project);
  const older = 'pinned-replay-older';
  const newer = 'pinned-replay-newer';
  const agent = 'pinned-replay-agent';
  const reservations = 'pinned-replay-reservations';
  const bucket = 'pinned-replay-provider';
  const olderRelease = { aggregateName: 'checkout', aggregateVersion: 1 };
  const newerRelease = { aggregateName: 'checkout', aggregateVersion: 2 };
  const service = { serviceName: 'reservations', serviceVersion: 2 };
  const rebuild = project === 'aggregate-adapter-failures-pinned-rebuild';
  const config = rebuild ? 'pinnedRebuildConfig' : 'pinnedStableConfig';
  const releaseSource = rebuild
    ? {
        sourcePath: join(dirname(configPath), 'checkoutRebuildV2.ts'),
        exportName: 'pinnedRebuildRelease',
      }
    : {
        sourcePath: join(dirname(configPath), 'checkoutV2.ts'),
        exportName: 'pinnedNewerRelease',
      };
  const [
    { host: olderHost, systemSpec: olderSpec },
    { host: newerHost, systemSpec },
  ] = await Promise.all([
    compileFixtureSystem(configPath, 'pinnedOlderConfig'),
    compileFixtureSystem(configPath, config),
  ]);
  // The rebuild fixture uses reservations before accepting checkout@2.
  const reservationHost = rebuild ? olderHost : newerHost;
  const reservationSpec = rebuild ? olderSpec : systemSpec;
  const { compatibilityDate, compatibilityFlags, bindings, durableObjects } =
    workerOptions;
  const common = { compatibilityDate, compatibilityFlags, modules: true };
  const rootNamespaces = selectNamespaces(name => rootRepos.has(name));
  const agentNamespaces = selectNamespaces(name => name.includes('Agent'));
  const ownerBindings = {
    [getOwnerReleaseBindingName(olderRelease)]: older,
    [getOwnerReleaseBindingName(newerRelease)]: newer,
    [getOwnerReleaseBindingName(service)]: reservations,
  };
  const [olderScript, newerScript, serviceScript, agentScript] =
    await Promise.all([
      bundlePinnedOwner({
        configPath,
        sourcePath: join(dirname(configPath), 'checkoutV1.ts'),
        exportName: 'pinnedOlderRelease',
        release: olderRelease,
        host: olderHost,
        withOwnerFaults: true,
      }),
      bundlePinnedOwner({
        configPath,
        ...releaseSource,
        release: newerRelease,
        host: newerHost,
        withOwnerFaults: true,
      }),
      bundlePinnedOwner({
        configPath,
        sourcePath: join(
          dirname(configPath),
          '../chain-command-delivery/reservationsV2.ts',
        ),
        exportName: 'reservationsV2',
        release: service,
        host: reservationHost,
      }),
      bundleTestWorker(
        {
          contents: makeDevelopmentAgentEntrypoint(
            resolve(agentMain),
            'config',
          ),
        },
        configPath,
        config,
      ),
    ]);
  const pinnedOwner = (
    name: string,
    release: IOwnerRelease,
    script: string,
    specHash: string,
  ) => {
    const classes = new Set(getOwnerReleaseDurableObjectClassNames(release));
    return {
      ...common,
      name,
      script,
      bindings: {
        ...bindings,
        ZEROSPIN_VERSION_METADATA: { id: name },
        ZEROSPIN_OWNER_RELEASE: release,

        ZEROSPIN_SYSTEM_SPEC_HASH: specHash,
      },
      durableObjects: {
        ...bindSystemRepos(stable, release),
        ...bindNamespaces(agentNamespaces, agent),
        ...selectNamespaces(className => classes.has(className)),
      },
      serviceBindings: {
        ...(name === newer
          ? { [getOwnerReleaseBindingName(olderRelease)]: older }
          : {}),
        INSTANCE_ROUTER: {
          name: stable,
          entrypoint: 'InstanceRouter',
          props: release,
        },
      },
      r2Buckets: { PINNED_PROVIDER: bucket },
    };
  };
  const snapshot = JSON.stringify({
    spec: systemSpec,
    ownerReleases: [
      { specHash: olderSpec.hash, release: olderRelease, versionId: older },
      { specHash: systemSpec.hash, release: newerRelease, versionId: newer },
      {
        specHash: reservationSpec.hash,
        release: service,
        versionId: reservations,
      },
    ].map(pin => ({
      ...pin,
    })),
  });
  return {
    setup: [
      "import { configureServingSystemSpec as configureFixtureSnapshot } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';",
      "import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';",
      `const fixture = ${snapshot}; configureFixtureSnapshot(JSON.stringify({ ...fixture, ownerReleases: fixture.ownerReleases.map(pin => ({ ...pin, systemId: getInstanceSystemId() })) }));`,
    ].join('\n'),
    miniflare: {
      ...common,
      bindings: {
        ...bindings,

        ZEROSPIN_SYSTEM_NAME: newerHost.systemName,
        ZEROSPIN_SYSTEM_SPEC_HASH: systemSpec.hash,
        ZEROSPIN_STORAGE_LAYOUT: SYSTEM_WORKER_STORAGE_LAYOUT,
        ZEROSPIN_VERSION_METADATA: { id: stable },
      },
      durableObjects: {
        ...rootNamespaces,
        ...bindNamespaces(agentNamespaces, agent),
        PINNED_SYSTEM_REPO: durableObjects.SYSTEM_REPO,
        PINNED_AGGREGATE_CHAIN: durableObjects.AGGREGATE_CHAIN,
        PINNED_SERVICE_CHAIN: durableObjects.SERVICE_CHAIN,
        ...bindNamespaces(
          {
            PINNED_OLDER_AGGREGATE_VERSION_CHAIN:
              durableObjects.AGGREGATE_VERSION_CHAIN,
            PINNED_OLDER_REPO: durableObjects.AGGREGATE_VERSION_REPO,
          },
          older,
        ),
        ...bindNamespaces(
          {
            PINNED_NEWER_AGGREGATE_VERSION_CHAIN:
              durableObjects.AGGREGATE_VERSION_CHAIN,
            PINNED_NEWER_REPO: durableObjects.AGGREGATE_VERSION_REPO,
          },
          newer,
        ),
      },
      r2Buckets: { BUCKET: bucket, PINNED_PROVIDER: bucket },
      serviceBindings: {
        ...ownerBindings,
        PINNED_OLDER_OWNER: older,
        PINNED_NEWER_OWNER: newer,
      },
      workers: [
        {
          ...common,
          name: agent,
          script: agentScript,
          bindings: {
            ...bindings,
            ZEROSPIN_SYSTEM_NAME: newerHost.systemName,
            ZEROSPIN_SYSTEM_SPEC_HASH: systemSpec.hash,
          },
          durableObjects: {
            ...agentNamespaces,
            ...bindSystemRepos(stable),
          },
          r2Buckets: { BUCKET: bucket },
        },
        pinnedOwner(older, olderRelease, olderScript, olderSpec.hash),
        pinnedOwner(newer, newerRelease, newerScript, systemSpec.hash),
        pinnedOwner(reservations, service, serviceScript, reservationSpec.hash),
      ],
    },
  };
}

async function pinnedServiceWorkers(configPath: string, project: string) {
  const stable = runnerName(project);
  const older = 'pinned-service-older';
  const newer = 'pinned-service-newer';
  const bucket = 'pinned-service-provider';
  const olderRelease = { serviceName: 'reservations', serviceVersion: 1 };
  const newerRelease = { serviceName: 'reservations', serviceVersion: 2 };
  const newerFixture =
    project === 'service-external-delivery-pinned-branch'
      ? {
          exportName: 'branchedReservationsV2',
          configFactory: 'pinnedBranchConfig',
        }
      : { exportName: 'reservationsV2', configFactory: undefined };
  const rootNamespaces = selectNamespaces(className =>
    rootRepos.has(className),
  );
  const releaseClasses = new Set(
    getOwnerReleaseDurableObjectClassNames(olderRelease),
  );
  const ownedNamespaces = selectNamespaces(className =>
    releaseClasses.has(className),
  );
  const { compatibilityDate, compatibilityFlags, bindings, durableObjects } =
    workerOptions;
  const [
    { host: olderHost, systemSpec: olderSpec },
    { host: newerHost, systemSpec },
  ] = await Promise.all([
    compileFixtureSystem(configPath, 'pinnedOlderConfig'),
    compileFixtureSystem(configPath, newerFixture.configFactory),
  ]);
  const [olderScript, newerScript] = await Promise.all([
    bundlePinnedOwner({
      configPath,
      sourcePath: join(dirname(configPath), 'reservationsV1.ts'),
      exportName: 'reservationsV1',
      release: olderRelease,
      host: olderHost,
      withOwnerFaults: true,
      pauseServiceOriginals: true,
    }),
    bundlePinnedOwner({
      configPath,
      sourcePath: join(dirname(configPath), `${newerFixture.exportName}.ts`),
      exportName: newerFixture.exportName,
      release: newerRelease,
      host: newerHost,
      withOwnerFaults: true,
    }),
  ]);
  const pinnedOwner = (
    name: string,
    release: IOwnerRelease,
    script: string,
    specHash: string,
  ) => ({
    name,
    modules: true,
    script,
    compatibilityDate,
    compatibilityFlags,
    bindings: {
      ...bindings,
      ZEROSPIN_VERSION_METADATA: { id: name },
      ZEROSPIN_OWNER_RELEASE: release,

      ZEROSPIN_SYSTEM_SPEC_HASH: specHash,
    },
    durableObjects: {
      ...bindSystemRepos(stable, release),
      ...ownedNamespaces,
    },
    serviceBindings: {
      INSTANCE_ROUTER: {
        name: stable,
        entrypoint: 'InstanceRouter',
        props: release,
      },
    },
    r2Buckets: { PINNED_PROVIDER: bucket },
  });
  const owners = [
    pinnedOwner(older, olderRelease, olderScript, olderSpec.hash),
    pinnedOwner(newer, newerRelease, newerScript, systemSpec.hash),
  ];
  const { release, source, exportName } = externalDeliveryUsers;
  const script = await bundlePinnedOwner({
    configPath,
    sourcePath: join(dirname(configPath), source),
    exportName,
    release,
    host: olderHost,
  });
  owners.push(pinnedOwner('pinned-users', release, script, olderSpec.hash));
  const ownerReleases = owners.map(({ name, bindings }) => ({
    release: bindings.ZEROSPIN_OWNER_RELEASE,
    versionId: name,
    specHash: bindings.ZEROSPIN_SYSTEM_SPEC_HASH,
  }));
  const snapshot = JSON.stringify({ spec: systemSpec, ownerReleases });
  return {
    setup: [
      "import { configureServingSystemSpec as configureFixtureSnapshot } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';",
      "import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';",
      `const fixture = ${snapshot}; configureFixtureSnapshot(JSON.stringify({ ...fixture, ownerReleases: fixture.ownerReleases.map(pin => ({ ...pin, systemId: getInstanceSystemId() })) }));`,
    ].join('\n'),
    miniflare: {
      compatibilityDate,
      compatibilityFlags: [...compatibilityFlags],
      bindings: {
        ...bindings,

        ZEROSPIN_SYSTEM_NAME: newerHost.systemName,
        ZEROSPIN_SYSTEM_SPEC_HASH: systemSpec.hash,
        ZEROSPIN_STORAGE_LAYOUT: SYSTEM_WORKER_STORAGE_LAYOUT,
        ZEROSPIN_VERSION_METADATA: { id: stable },
      },
      durableObjects: {
        ...rootNamespaces,
        PINNED_OLDER_SERVICE_VERSION_CHAIN: {
          ...durableObjects.SERVICE_VERSION_CHAIN,
          scriptName: older,
        },
        PINNED_NEWER_SERVICE_VERSION_CHAIN: {
          ...durableObjects.SERVICE_VERSION_CHAIN,
          scriptName: newer,
        },
        PINNED_OLDER_SERVICE_REPO: {
          ...durableObjects.SERVICE_VERSION_REPO,
          scriptName: older,
        },
        PINNED_NEWER_SERVICE_REPO: {
          ...durableObjects.SERVICE_VERSION_REPO,
          scriptName: newer,
        },
      },
      r2Buckets: { BUCKET: 'BUCKET', PINNED_PROVIDER: bucket },
      serviceBindings: {
        ...Object.fromEntries(
          ownerReleases.map(({ release, versionId }) => [
            getOwnerReleaseBindingName(release),
            versionId,
          ]),
        ),
      },
      workers: owners,
    },
  };
}

async function bundlePinnedOwner({
  configPath,
  sourcePath,
  exportName,
  release,
  host,
  withOwnerFaults = false,
  pauseServiceOriginals = false,
}: {
  configPath: string;
  sourcePath: string;
  exportName: string;
  release: IOwnerRelease;
  host: Parameters<typeof makeOwnerReleaseEntrypoint>[0]['host'];
  withOwnerFaults?: boolean;
  pauseServiceOriginals?: boolean;
}) {
  const contents = makeOwnerReleaseEntrypoint({
    frameworkMain: resolve(
      'aggregateName' in release ? aggregateOwnerMain : serviceOwnerMain,
    ),
    source: { modulePath: resolve(sourcePath), exportName },
    release,
    host,
  });
  return bundleTestWorker({ contents }, configPath, undefined, {
    withOwnerFaults,
    pauseServiceOriginals,
  });
}

async function compileFixtureSystem(
  configPath: string,
  configFactory?: string,
) {
  const configModule = await bundleTestWorker(
    {
      contents: `
    import config from 'config';
    import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
    const systemSpec = makeSystemSpec({ system: config.system });
    export default {
      systemSpec,
      host: { systemName: systemSpec.systemName },
    };
  `,
    },
    configPath,
    configFactory,
    { evaluateConfig: true },
  );
  const configUrl =
    'data:text/javascript;base64,' +
    Buffer.from(configModule).toString('base64');
  const {
    default: system,
  }: {
    default: {
      systemSpec: ISystemSpec;
      host: Parameters<typeof makeOwnerReleaseEntrypoint>[0]['host'];
    };
  } = await import(/* @vite-ignore */ configUrl);
  return system;
}

async function bundleTestWorker(
  main: string | { contents: string },
  configPath: string,
  configFactory?: string,
  options?: {
    withOwnerFaults?: boolean;
    agentOwner?: 'Aggregate' | 'Service';
    evaluateConfig?: boolean;
    pauseServiceOriginals?: boolean;
    pauseTeamDigestOriginals?: boolean;
    serviceInitializerBarrier?: string;
    observeServiceReplayFrom?: string;
  },
): Promise<string> {
  const wrapOwner =
    options?.withOwnerFaults ||
    options?.agentOwner ||
    options?.pauseTeamDigestOriginals ||
    options?.serviceInitializerBarrier !== undefined ||
    options?.observeServiceReplayFrom !== undefined;
  const { outputFiles } = await build({
    ...(wrapOwner
      ? {
          stdin: {
            contents: `
              import { env, RpcTarget } from 'cloudflare:workers';
              import OwnerReleaseWorker from 'pinned-owner';
              export * from 'pinned-owner';
              ${
                options?.agentOwner
                  ? `
                import {
                  ${options.agentOwner}VersionRepo as OwnerRepo,
                  ${options.agentOwner}VersionChain as ReleaseHistory,
                } from 'pinned-owner';
                export class ${options.agentOwner}VersionRepo extends OwnerRepo {
                  get ${options.agentOwner === 'Aggregate' ? 'finalizeCommandSubscriber' : 'executeCommandSubscriber'}() {
                    const subscriber = super.${options.agentOwner === 'Aggregate' ? 'finalizeCommandSubscriber' : 'executeCommandSubscriber'};
                    return new class extends RpcTarget {
                      async receive(input) {
                        if (await env.BUCKET.head('agent-test/pause-execution')) {
                          throw new Error('Agent test paused owner execution');
                        }
                        return subscriber.receive(input);
                      }
                    }();
                  }
                  async readPage(cursor, minimumIndex) {
                    const mode = await (await env.BUCKET.get('agent-test/import'))?.text();
                    if (mode === 'interrupt' && cursor !== null) {
                      await env.BUCKET.put('agent-test/interrupted', JSON.stringify(cursor));
                      throw new Error('Agent import interrupted');
                    }
                    if (mode === 'forbid' || (mode === 'resume' && cursor === null)) {
                      throw new Error('Agent import restarted');
                    }
                    const reply = await super.readPage(cursor, minimumIndex);
                    if (mode?.startsWith('invalid-') && reply.result._tag === 'Success') {
                      const page = reply.result.success;
                      if (cursor === null) {
                        // First commit a valid prefix. Corrupt only the final owner page.
                        page.rows = page.rows.slice(0, 1);
                        page.checkpoint = null;
                      } else if (mode === 'invalid-duplicate') page.rows.push(page.rows[0]);
                      else if (mode === 'invalid-identity') page.rows[0].resourceId = 'arv_other';
                      else if (mode === 'invalid-checkpoint') page.checkpoint.caughtUpThrough = 0;
                      else if (mode === 'invalid-deleted') page.rows[0].deleted = 'false';
                    }
                    return reply;
                  }
                }
                export class ${options.agentOwner}VersionChain extends ReleaseHistory {
                  async enrollAgentFromImportedCheckpoint(input) {
                    if (this.key.aggregateId !== undefined && this.key.aggregateId !== 'acc_agent') {
                      return super.enrollAgentFromImportedCheckpoint(input);
                    }
                    const gate = 'agent-test/enrollment';
                    let mode = await (await env.BUCKET.get(gate))?.text();
                    if (mode) await env.BUCKET.put('agent-test/offered', JSON.stringify(input));
                    while (mode === 'hold') {
                      await new Promise(resolve => setTimeout(resolve, 20));
                      mode = await (await env.BUCKET.get(gate))?.text();
                    }
                    if (mode === 'before') throw new Error('Enrollment interrupted');
                    const reply = await super.enrollAgentFromImportedCheckpoint(input);
                    if (mode === 'hold-reply' && reply.result._tag === 'Success') {
                      await env.BUCKET.put('agent-test/enrolled', JSON.stringify(input));
                      while (await env.BUCKET.head(gate)) {
                        await new Promise(resolve => setTimeout(resolve, 20));
                      }
                    }
                    if (mode === 'after') throw new Error('Lost enrollment reply');
                    return reply;
                  }
                  async retireAgentSubscription(input) {
                    if (await env.BUCKET.head('aggregate-agent-test/pause-retirement/' + this.key.aggregateId)) {
                      throw new Error('pause subscription retirement');
                    }
                    const reply = await super.retireAgentSubscription(input);
                    if (await env.BUCKET.head('agent-test/lose-retirement')) {
                      await env.BUCKET.put('agent-test/retired', JSON.stringify({ ...this.key, ...input }));
                      throw new Error('Lost retirement reply');
                    }
                    return reply;
                  }
                }
              `
                  : ''
              }
              ${
                options?.serviceInitializerBarrier
                  ? `
                import { ServiceVersionRepo as ReleaseRepo } from 'pinned-owner';
                import { waitForInitializerTestRelease } from ${JSON.stringify(options.serviceInitializerBarrier)};
                export class ServiceVersionRepo extends ReleaseRepo {
                  async deliverCommands(commands) {
                    if (commands.some(command => command.origin === 'initialization')) {
                      await waitForInitializerTestRelease('execution');
                    }
                    return super.deliverCommands(commands);
                  }
                }
              `
                  : ''
              }
              ${
                options?.pauseTeamDigestOriginals
                  ? `
                import { AggregateVersionRepo as ReleaseRepo } from 'pinned-owner';
                export class AggregateVersionRepo extends ReleaseRepo {
                  async deliverCommands(commands) {
                    for (const command of commands) {
                      if (await env.BUCKET.head('hold-team-digest/' + command.aggregateId + '/' + command.aggregateIndex)) {
                        throw new Error('Pause Team original execution');
                      }
                    }
                    return super.deliverCommands(commands);
                  }
                }
              `
                  : ''
              }
              ${
                options?.pauseServiceOriginals
                  ? `
                import { ServiceVersionRepo as ReleaseRepo } from 'pinned-owner';
                export class ServiceVersionRepo extends ReleaseRepo {
                  get executeCommandSubscriber() {
                    const subscriber = super.executeCommandSubscriber;
                    return new class extends RpcTarget {
                      async receive(input) {
                        if (await env.PINNED_PROVIDER.head('pause-service-originals')) {
                          throw new Error('Pause ServiceVersionRepo original execution');
                        }
                        return subscriber.receive(input);
                      }
                    }();
                  }
                }
              `
                  : ''
              }
              ${
                options?.withOwnerFaults
                  ? `
              export default class extends OwnerReleaseWorker {
                async fetch(request) {
                  const path = new URL(request.url).pathname;
                  const bucket = env.PINNED_PROVIDER;
                  if (${JSON.stringify([PREPARE_AGGREGATE_REPLAY_PATH, PREPARE_SERVICE_REPLAY_PATH])}.includes(path)
                    && await bucket.head('replay-source-unavailable')) {
                    return new Response(null, { status: 503 });
                  }
                  return super.fetch(request);
                }
              }
              `
                  : options?.agentOwner
                    ? `
                      export default class extends OwnerReleaseWorker {
                        async validate${options.agentOwner}Admission(systemId, command) {
                          const pause = 'agent-test/validate-v1';
                          if (command.origin === 'scheduled' && command.agentVersion === 1 && await env.BUCKET.head(pause)) {
                            await env.BUCKET.put('agent-test/validating', JSON.stringify(command));
                            while (await env.BUCKET.head(pause)) {
                              await new Promise(resolve => setTimeout(resolve, 20));
                            }
                          }
                          if (await env.BUCKET.head('agent-test/unavailable')) {
                            throw new Error('Owner validation unavailable');
                          }
                          return super.validate${options.agentOwner}Admission(systemId, command);
                        }
                      }
                    `
                    : options?.observeServiceReplayFrom !== undefined
                      ? `
                        import { observeReplayFixture } from ${JSON.stringify(options.observeServiceReplayFrom)};
                        export default class extends OwnerReleaseWorker {
                          async fetch(request) {
                            return observeReplayFixture(request) ?? super.fetch(request);
                          }
                        }
                      `
                      : 'export default OwnerReleaseWorker;'
              }
            `,
            resolveDir: process.cwd(),
          },
        }
      : typeof main === 'string'
        ? { entryPoints: [main] }
        : { stdin: { ...main, resolveDir: process.cwd() } }),
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:*', 'node:*'],
    tsconfigRaw: {
      compilerOptions: {
        baseUrl: '.',
        paths: {
          '@zerospin/core/*': ['./packages/core/src/*'],
          '@zerospin/error': ['./packages/error/src/index.ts'],
          '@zerospin/logger': ['./packages/logger/src/index.ts'],
          '@zerospin/shapes': ['./packages/shapes/src/index.ts'],
          '@zerospin/agent-worker/*': ['./packages/agent-worker/src/*'],
          '@zerospin/owner-release-worker/*': [
            './packages/owner-release-worker/src/*',
          ],
          '@zerospin/system-worker': ['./packages/system-worker/src/index.ts'],
          '@zerospin/system-worker/*': ['./packages/system-worker/src/*'],
        },
      },
    },
    plugins: [
      {
        name: 'workerd-fixture-modules',
        setup(builder) {
          if (options?.evaluateConfig) {
            builder.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
              path: 'cloudflare:workers',
              namespace: 'fixture-env',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture-env' }, () => ({
              contents: 'export const env = {};',
            }));
          }
          if (typeof main !== 'string' && wrapOwner) {
            builder.onResolve({ filter: /^pinned-owner$/ }, () => ({
              path: 'pinned-owner',
              namespace: 'pinned-owner',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'pinned-owner' }, () => ({
              ...main,
              resolveDir: process.cwd(),
            }));
          }
          builder.onResolve({ filter: /^config$/ }, args => ({
            path: args.path,
            namespace: 'pinned-release-config',
          }));
          builder.onLoad(
            { filter: /.*/, namespace: 'pinned-release-config' },
            () => ({
              contents:
                configFactory === undefined
                  ? `export { default } from ${JSON.stringify(resolve(configPath))};`
                  : `import { ${configFactory} } from ${JSON.stringify(resolve(configPath))}; export default ${configFactory}();`,
              resolveDir: process.cwd(),
            }),
          );
        },
      },
    ],
  });
  const script = outputFiles[0];
  if (script === undefined) throw new Error(`Missing ${configFactory} bundle`);
  return script.text;
}
