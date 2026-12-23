import { makeSessionFailureObserver } from '@zerospin/browser/Node/makeSessionFailureObserver';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import type { ISessionFailureReport } from '@zerospin/core/sessionFailure/types';
import { primitives, type IAnyTables } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

const counter = makeModelVersion(
  defineModel({ name: 'counter', abbreviation: 'cnt' }),
  { version: 1, attributes: { amount: primitives.integer() }, indexes: [] },
);
export const models = { counter };
const projections = {
  counter: { model: counter, fields: ['createdAt', 'updatedAt', 'amount'] },
} as const;
const operations = { update: counter.operations.update };
export const incrementContract = {
  version: 1,
  payload: {},
  result: Schema.Number,
  models: projections,
  operations,
  program: Effect.fn('increment.program')(function* (
    props: IContractProgramInput<
      { db: IContractReadDb<IProjectedReadModels<typeof projections>> },
      typeof operations
    >,
  ) {
    const { db, operations } = props;
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: 'cnt_shared' } },
    });
    if (!row) throw new Error('Missing seeded counter');
    yield* operations.update({
      resourceId: row.id,
      attributes: { amount: row.amount + 1 },
    });
    return row.amount + 1;
  }),
} as const;

export const member = {
  systemName: 'replica',
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'member',
};
export const memberFields = {
  memberId: Schema.String,
  authorization: Schema.Struct({ role: Schema.String }),
};
export const memberClaims = {
  memberId: 'member',
  authorization: { role: 'reader' },
};
export const baseline = {
  modelName: 'counter',
  version: 1,
  id: 'cnt_shared',
  amount: 0,
  createdAt: new Date('2026-10-26T00:00:00.000Z'),
  updatedAt: new Date('2026-10-26T00:00:00.000Z'),
};
export const snapshot = {
  _tag: 'Snapshot',
  generation: 0,
  identity: {
    ...member,
    apiUrl: 'https://replica.example',
    publishableKey: 'pub_replica',
    definitionHash: 'replica',
  },
  state: {
    localAvailability: 'available',
    authentication: 'verified',
    synchronization: 'online',
    blockedWork: false,
    admissionRejection: null,
    failure: null,
  },
  metadata: {
    nodeId: 'node_replica',
    sessionKey: 'replica',
    admittedThroughPushIndex: 0,
    dispositionChainHash: '0'.repeat(64),
    pushPaused: false,
  },
  nodeIndex: 0,
  pushIndex: 0,
  outcomeIndex: 0,
  resources: [baseline],
  commandCoverage: [],
} as const;
export const sessionId = 'sesn_replica' as const;
export const allocation = {
  sessionId,
  sessionIndex: 1,
  commandName: 'increment',
  nodeId: 'node_replica',
  nodeIndex: 1,
  pushIndex: 1,
  resolution: null,
} as const;
export const failure = {
  _tag: 'ZerospinError',
  code: 'private-command-denied',
  message: 'The originating command failed',
  status: 403,
  extra: { reason: 'private' },
} as const;
export const resolution = {
  id: 'cmd_counter_assigned',
  commandName: 'increment',
  failure,
} as const;

export function invalidSnapshots(
  initial: IAggregateNodeDelivery | IServiceNodeDelivery,
) {
  const { identity, metadata } = initial;
  const invalid = 'session-node-record-invalid';
  const conflict = 'session-snapshot-identity-conflict';
  const mismatch = 'session-claims-mismatch';
  return [
    ['unknown tag', { _tag: 'Unknown' }, invalid],
    [
      'missing state fields',
      { state: { localAvailability: 'available' } },
      invalid,
    ],
    [
      'partial allocation',
      { commandCoverage: [{ ...allocation, nodeIndex: null }] },
      'session-snapshot-pending-partition-invalid',
    ],
    [
      'missing hash',
      { metadata: { ...metadata, dispositionChainHash: null } },
      'node-execution-checkpoint-invalid',
    ],
    [
      'systemName',
      { identity: { ...identity, systemName: 'other' } },
      conflict,
    ],
    ['actorName', { identity: { ...identity, actorName: 'other' } }, conflict],
    ['actorVersion', { identity: { ...identity, actorVersion: 2 } }, conflict],
    [
      'sessionName',
      { identity: { ...identity, sessionName: 'other' } },
      conflict,
    ],
    [
      'malformed claims',
      {
        identity: {
          ...identity,
          claims: { ...identity.claims, memberId: null },
        },
      },
      mismatch,
    ],
    [
      'different role',
      {
        identity: {
          ...identity,
          claims: { ...identity.claims, authorization: { role: 'writer' } },
        },
      },
      mismatch,
    ],
  ] as const;
}

export const changedBinding = [
  { field: 'definitionHash', changed: { definitionHash: 'other' } },
  { field: 'publishableKey', changed: { publishableKey: 'other' } },
  { field: 'apiUrl', changed: { apiUrl: 'https://other.example' } },
];

export function openReplicaDb<TABLES extends IAnyTables>(otherTables: TABLES) {
  return Effect.gen(function* () {
    const opened = yield* openTestDb(models);
    const dbConfig = makeResourceDbConfig({ models, otherTables });
    const db = makeSqliteDrizzle(opened.db.$client, dbConfig);
    yield* provisionDb({ db, definition: dbConfig.definition });
    return { dbConfig, db };
  });
}

type IClaims = Readonly<Record<string, unknown>>;
export function observeReplica(
  props: Pick<
    Parameters<typeof makeSessionFailureObserver>[0],
    'recognizeFailure' | 'reportFailure'
  > & { pendingCount(): number },
) {
  const { recognizeFailure, reportFailure, pendingCount } = props;
  const controller = new AbortController();
  const current = () => !controller.signal.aborted;
  const originatingCommands = new Map<string, string>();
  const reports: ISessionFailureReport[] = [];
  const authenticated: IClaims[] = [];
  const outbox: (number | 'wake' | 'reset')[] = [];
  const hooks: { claims?(claims: IClaims): void; report?(): void } = {};
  const observer = makeSessionFailureObserver({
    isCurrent: current,
    originatingCommands,
    recognizeFailure,
    reportFailure: report => {
      hooks.report?.();
      reports.push(report);
      reportFailure(report);
    },
  });
  return {
    controller,
    hooks,
    reports,
    authenticated,
    outbox,
    originatingCommands,
    bindings: {
      sessionId,
      current,
      originatingCommands,
      observer,
      onAuthenticatedClaims(claims: IClaims) {
        authenticated.push(structuredClone(claims));
        hooks.claims?.(claims);
      },
      stagedCommandOutbox: {
        pendingCount,
        installed: (index: number) => outbox.push(index),
        wake: () => outbox.push('wake'),
        reset: () => outbox.push('reset'),
      },
    },
  };
}
