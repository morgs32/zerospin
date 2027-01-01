import type {
  IAggregateResourcePage,
  IAggregateResourceRequest,
} from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { aggregateChainNameUtils } from '../../src/AggregateChain/aggregateChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { accountV1 } from './accountV1.ts';
import { system } from './system.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const release = { aggregateName: 'account', aggregateVersion: 1 };
const actor = { actorName: 'reader', actorVersion: 1 };
const reader = accountV1.actors.reader;
const aggregateSessionLock = makeAggregateSessionLock({
  ...release,
  ...actor,
  sessionName: 'repositories',
  identity: reader.authentication.identity,
  claimsSchema: reader.claimsSchema,
  contracts: reader.contracts,
  models: reader.exposedModels,
  modelNames: ['organization', 'repository'],
});

function view(aggregateId: string, userId = 'alice') {
  const identity = { userId };
  const key = {
    systemId: getInstanceSystemId(),
    ...release,
    aggregateId,
    ...actor,
    identity,
  };
  const repo = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(aggregateActorVersionRepoNameUtils.makeName(key)),
  );
  const admission = {
    kind: 'aggregateActor' as const,
    ...release,
    aggregateId,
    claims: {
      aggregateId,
      identity,
      projection: identity,
      claims: {},
      identityBindings: {},
    },
    nodeId: null,
    aggregateSessionLock,
  };
  async function read(request: IAggregateResourceRequest) {
    const { result } = await repo.readResourceChanges(admission, request);
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
    return result.success;
  }
  async function snapshot() {
    const { result } = await runInDurableObject(repo, instance =>
      instance.getSnapshot({
        aggregateId,
        aggregateName: key.aggregateName,
        ...actor,
        claims: admission.claims,
        sessionName: aggregateSessionLock.sessionName,
        nodeId: null,
      }),
    );
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
    return result.success;
  }
  return { key, repo, admission, read, snapshot };
}

async function initializeFromRead({
  repo,
  admission,
}: ReturnType<typeof view>) {
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(repo);
        return (await repo.readResourceChanges(admission, { afterIndex: null }))
          .result;
      },
      { timeout: 4000 },
    )
    .toMatchObject({ _tag: 'Success' });
}

async function connect({ repo, admission }: ReturnType<typeof view>) {
  const response = await repo.fetch(
    'https://system/ws-aggregate-session-commands',
    {
      headers: {
        Upgrade: 'websocket',
        'x-zerospin-admission': JSON.stringify(admission),
      },
    },
  );
  const socket = response.webSocket;
  if (!socket) expect.fail('Expected the AggregateActorVersionRepo socket');
  socket.accept();
  onTestFinished(() => socket.close());
}

function stage(pages: readonly IAggregateResourcePage[]) {
  const rows = new Map<string, unknown>();
  for (const page of pages) {
    for (const row of page.rows) {
      const key = row.modelName + '/' + row.resourceId;
      if (row.deleted) rows.delete(key);
      else rows.set(key, JSON.parse(row.resource));
    }
  }
  return Object.fromEntries(rows);
}

const aggregateId = 'acc_selection';
const outcome = {
  _tag: 'Success' as const,
  success: null,
  finalizedAt: new Date(2000),
};
const evaluation = {
  ...release,
  aggregateId,
  origin: 'direct',
  commandName: 'seed',
  contractVersion: 1,
  payload: '{}',
  outcome,
} as const;
const repository = { modelName: 'repository', modelVersion: 1 };
beforeEach(async () => {
  const projection = view(aggregateId);
  const { key } = projection;
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const chain = env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(aggregateChainNameUtils.makeName(key)),
  );
  const { result } = await chain.admitDirectCommand({
    command: {
      ...release,
      aggregateId: key.aggregateId,
      origin: 'direct',
      commandName: 'seed',
      contractVersion: 1,
      payload: '{}',
    },
  });
  expect(result).toMatchObject({ success: { aggregateIndex: 1 } });
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await initializeFromRead(projection);
});

it('installs the latest 100 across ties, eviction and changes to staged rows', async () => {
  const projection = view(aggregateId);
  const { key, repo, read, snapshot, admission } = projection;
  const first = await read({ afterIndex: null });
  expect(first.checkpoint).toBeNull();
  expect(first.rows).toHaveLength(64);
  expect(first.rows[0]).toMatchObject({
    modelName: 'organization',
    resourceId: 'org_one',
    lastIndex: 1,
  });
  expect(first.rows[1]).toMatchObject({
    modelName: 'repository',
    resourceId: 'rep_101',
    lastIndex: 1,
  });
  const last = await read({ cursor: first.cursor! });
  expect(last.checkpoint?.aggregateIndex).toBe(1);
  expect(last.rows).toHaveLength(37);
  expect(last.rows.at(-1)?.resourceId).toBe('rep_200');
  async function compare(pages: IAggregateResourcePage[]) {
    const { resources, aggregateIndex, dispositionChainHash } =
      await snapshot();
    expect(pages.at(-1)?.checkpoint).toEqual({
      aggregateIndex,
      dispositionChainHash,
    });
    expect(stage(pages)).toEqual(
      Object.fromEntries(
        resources.map(row => [
          row.modelName + '/' + row.id,
          JSON.parse(JSON.stringify(row)),
        ]),
      ),
    );
  }
  await compare([first, last]);

  const history = env.AGGREGATE_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateVersionChainNameUtils.makeName(key)),
  );
  await runInDurableObject(history, ({ db, schema }) => {
    expect(
      db.select().from(schema.actorVersionRepoFanoutSubscribers).all(),
    ).toEqual([]);
  });
  await connect(projection);
  await expect
    .poll(() =>
      runInDurableObject(
        history,
        ({ db, schema }) =>
          db.select().from(schema.actorVersionRepoFanoutSubscribers).all()
            .length,
      ),
    )
    .toBe(1);
  const hash2 = advanceDispositionChainHash({
    aggregateIndex: 2,
    commandId: 'cmd_02',
    previousDispositionChainHash: last.checkpoint!.dispositionChainHash,
    outcome,
  });

  const second = await history.appendEvaluatedCommands({
    commands: [
      {
        ...evaluation,
        id: 'cmd_02',
        aggregateIndex: 2,
        dispositionChainHash: hash2,
        operations: [
          {
            ...repository,
            operationName: 'delete',
            resourceId: 'rep_102',
            operationIndex: 0,
            body: '{}',
          },
          {
            ...repository,
            operationName: 'update',
            resourceId: 'rep_103',
            operationIndex: 1,
            body: JSON.stringify({ attributes: { name: 'edited' } }),
          },
          ...['rep_201', 'rep_202'].map((resourceId, index) => ({
            ...repository,
            resourceId,
            operationName: 'create' as const,
            operationIndex: index + 2,
            body: JSON.stringify({
              attributes: { ownerId: 'org_one', name: resourceId },
            }),
          })),
        ],
      },
    ],
  });
  expect(second.result._tag).toBe('Success');
  await expect.poll(async () => (await snapshot()).aggregateIndex).toBe(2);
  const resumed = await read({ cursor: first.cursor! });
  expect(
    resumed.rows.filter(row => row.deleted).map(row => row.resourceId),
  ).toEqual(['rep_101', 'rep_102']);
  await compare([first, resumed]);
  const incremental = await read({
    afterIndex: 1,
    view: last.view!,
    dispositionChainHash: last.checkpoint!.dispositionChainHash,
  });
  expect(incremental.rows.map(row => row.resourceId)).toEqual([
    'rep_101',
    'rep_102',
    'rep_103',
    'rep_201',
    'rep_202',
  ]);
  await compare([first, last, incremental]);
  expect(
    await read({
      afterIndex: 2,
      view: incremental.view!,
      dispositionChainHash: hash2,
    }),
  ).toEqual({
    rows: [],
    cursor: null,
    checkpoint: incremental.checkpoint,
    view: incremental.view,
  });

  // A valid checkpoint hash for another position cannot establish this base.
  for (const [label, afterIndex, dispositionChainHash, expected] of [
    [
      'before enrollment',
      0,
      genesisDispositionChainHash(),
      'projection-checkpoint-before-enrollment',
    ],
    ['ahead of current head', 3, hash2, 'projection-checkpoint-ahead'],
    [
      'wrong current hash',
      2,
      last.checkpoint!.dispositionChainHash,
      'projection-checkpoint-conflict',
    ],
    ['wrong historical hash', 1, hash2, 'projection-checkpoint-conflict'],
    ['wrong binding', 2, hash2, 'projection-resource-view-mismatch'],
  ] as const) {
    const { result } = await repo.readResourceChanges(admission, {
      afterIndex,
      dispositionChainHash,
      view: last.view!,
    });
    expect(result, label).toMatchObject({
      _tag: 'Failure',
      failure: { code: expected },
    });
  }

  // The organization alone changes. All 100 repositories leave and then
  // re-enter, including rows not yet staged by the fresh reader.
  const partial = await read({ afterIndex: null });
  const relation = {
    modelName: 'organization',
    modelVersion: 1,
    operationName: 'update' as const,
    resourceId: 'org_one',
    operationIndex: 0,
  };
  const hash3 = advanceDispositionChainHash({
    aggregateIndex: 3,
    commandId: 'cmd_03',
    previousDispositionChainHash: hash2,
    outcome,
  });
  const hide = await history.appendEvaluatedCommands({
    commands: [
      {
        ...evaluation,
        id: 'cmd_03',
        aggregateIndex: 3,
        dispositionChainHash: hash3,
        operations: [
          {
            ...relation,
            body: JSON.stringify({ attributes: { admin: 'bob' } }),
          },
        ],
      },
    ],
  });
  expect(hide.result._tag).toBe('Success');
  await expect.poll(async () => (await snapshot()).aggregateIndex).toBe(3);
  const exits = await read({ cursor: partial.cursor! });
  expect(exits.cursor?.startedAtIndex).toBe(2);
  const remaining = await read({ cursor: exits.cursor! });
  expect(
    [...exits.rows, ...remaining.rows].filter(row => row.deleted),
  ).toHaveLength(101);
  await compare([partial, exits, remaining]);
  expect(await read({ afterIndex: null })).toEqual({
    rows: [],
    cursor: null,
    checkpoint: remaining.checkpoint,
    view: remaining.view,
  });
  const inProgress = await read({
    afterIndex: 1,
    view: last.view!,
    dispositionChainHash: last.checkpoint!.dispositionChainHash,
  });
  expect(inProgress.rows).toHaveLength(64);
  expect(inProgress.rows.every(row => row.deleted)).toBe(true);
  const hash4 = advanceDispositionChainHash({
    aggregateIndex: 4,
    commandId: 'cmd_04',
    previousDispositionChainHash: hash3,
    outcome,
  });
  const show = await history.appendEvaluatedCommands({
    commands: [
      {
        ...evaluation,
        id: 'cmd_04',
        aggregateIndex: 4,
        dispositionChainHash: hash4,
        operations: [
          {
            ...relation,
            body: JSON.stringify({ attributes: { admin: 'alice' } }),
          },
        ],
      },
    ],
  });
  expect(show.result._tag).toBe('Success');
  await expect.poll(async () => (await snapshot()).aggregateIndex).toBe(4);
  const reentry = await read({
    afterIndex: 3,
    view: remaining.view!,
    dispositionChainHash: hash3,
  });
  expect(reentry.cursor?.startedAtIndex).toBeNull();
  const tail = await read({ cursor: reentry.cursor! });
  expect(
    [...reentry.rows, ...tail.rows].every(
      row => row.lastIndex === 4 && !row.deleted,
    ),
  ).toBe(true);
  await compare([reentry, tail]);
  // Re-entry moved all 101 keys beyond this incremental reader's cursor.
  const moved = await read({ cursor: inProgress.cursor! });
  await compare([
    first,
    last,
    inProgress,
    moved,
    await read({ cursor: moved.cursor! }),
  ]);
  const behind = await read({
    afterIndex: 1,
    view: last.view!,
    dispositionChainHash: last.checkpoint!.dispositionChainHash,
  });
  expect(
    behind.rows.filter(row => row.deleted).map(row => row.resourceId),
  ).toEqual(['rep_101', 'rep_102']);
  await compare([first, last, behind, await read({ cursor: behind.cursor! })]);
});

it('rejects malformed requests and cursors from a different selection before reading', async () => {
  const { repo, read, admission } = view(aggregateId);
  const first = await read({ afterIndex: null });
  const cursor = first.cursor!;
  const subset = {
    ...admission,
    aggregateSessionLock: {
      ...aggregateSessionLock,
      models: { organization: aggregateSessionLock.models.organization! },
    },
  };
  const access = vi.spyOn(AggregateVersionRepo.prototype, 'checkSessionAccess');
  for (const [label, subject, request, code] of [
    [
      'different lock',
      subset,
      { cursor },
      'projection-resource-cursor-invalid',
    ],
    [
      'different start',
      admission,
      { cursor: { ...cursor, startedAtIndex: 2 } },
      'projection-resource-cursor-invalid',
    ],
    [
      'different position',
      admission,
      { cursor: { ...cursor, resourceId: 'rep_101' } },
      'projection-resource-cursor-invalid',
    ],
    [
      'foreign model',
      admission,
      { cursor: { ...cursor, modelName: 'private' } },
      'projection-resource-cursor-invalid',
    ],
    [
      'negative index',
      admission,
      {
        afterIndex: -1,
        dispositionChainHash: '0'.repeat(64),
        view: '0'.repeat(64),
      },
      'projection-resource-request-invalid',
    ],
    [
      'mixed request',
      admission,
      { afterIndex: null, cursor },
      'projection-resource-request-invalid',
    ],
  ] as const) {
    const { result } = await repo.readResourceChanges(subject, request);
    expect(result, label).toMatchObject({ _tag: 'Failure', failure: { code } });
  }
  expect(access).not.toHaveBeenCalled();
});

it('refuses mismatched admission fields before reading the selection', async () => {
  const { repo, admission } = view(aggregateId);
  const { origin } = aggregateSessionLock;
  const wrongOwner = 'projection-state-owner-mismatch';
  const access = vi.spyOn(AggregateVersionRepo.prototype, 'checkSessionAccess');
  for (const [label, subject, code] of [
    ['Aggregate name', { ...admission, aggregateName: 'other' }, wrongOwner],
    ['Aggregate id', { ...admission, aggregateId: 'acc_other' }, wrongOwner],
    ['Aggregate version', { ...admission, aggregateVersion: 2 }, wrongOwner],
    [
      'Actor name',
      {
        ...admission,
        aggregateSessionLock: {
          ...aggregateSessionLock,
          origin: { ...origin, actorName: 'member' },
        },
      },
      wrongOwner,
    ],
    [
      'Actor version',
      {
        ...admission,
        aggregateSessionLock: {
          ...aggregateSessionLock,
          origin: { ...origin, actorVersion: 2 },
        },
      },
      wrongOwner,
    ],
    [
      'identity',
      view(aggregateId, 'bob').admission,
      'projection-state-identity-mismatch',
    ],
    [
      'projection',
      {
        ...admission,
        claims: { ...admission.claims, projection: { userId: 'bob' } },
      },
      'session-websocket-admission-invalid',
    ],
    [
      'expired',
      { ...admission, claims: { ...admission.claims, expiresAt: 0 } },
      'session-access-expired',
    ],
  ] as const) {
    const { result } = await repo.readResourceChanges(subject, {
      afterIndex: null,
    });
    expect(result, label).toMatchObject({ _tag: 'Failure', failure: { code } });
  }
  expect(access).not.toHaveBeenCalled();
});

it('seeks the live prefix and full suffix in Worker SQLite with 100,000 old exits', async () => {
  const { repo, admission } = view(aggregateId);
  await runInDurableObject(repo, async (instance, state) => {
    const { sql } = state.storage;
    sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 100000)
      INSERT INTO resourceChangeIndex (modelName,resourceId,lastIndex,deleted)
      SELECT 'repository', 'rep_old' || i, 0, 1 FROM n`);
    const subset = {
      ...admission,
      aggregateSessionLock: {
        ...aggregateSessionLock,
        models: { repository: aggregateSessionLock.models.repository! },
      },
    };
    const queries = vi.spyOn(sql, 'exec');
    const first = (
      await instance.readResourceChanges(subset, { afterIndex: null })
    ).result;
    if (first._tag === 'Failure') expect.fail(JSON.stringify(first.failure));
    const second = (
      await instance.readResourceChanges(subset, {
        cursor: first.success.cursor!,
      })
    ).result;
    if (second._tag === 'Failure') expect.fail(JSON.stringify(second.failure));
    expect(first.success.rows).toHaveLength(64);
    expect(second.success.rows).toHaveLength(36);
    const incremental = (
      await instance.readResourceChanges(subset, {
        afterIndex: 1,
        view: second.success.view!,
        dispositionChainHash: second.success.checkpoint!.dispositionChainHash,
      })
    ).result;
    expect(incremental).toMatchObject({
      success: { rows: [], checkpoint: second.success.checkpoint },
    });
    const calls = queries.mock.calls.filter(([statement]) =>
      /from "resourceChangeIndex"/i.test(statement),
    );
    queries.mockRestore();
    const plans = calls.map(([statement, ...bindings]) =>
      sql
        .exec('EXPLAIN QUERY PLAN ' + statement, ...bindings)
        .toArray()
        .map(row => row.detail),
    );
    expect(plans).toEqual([
      [
        'SEARCH resourceChangeIndex USING COVERING INDEX resource_change_live (lastIndex<?)',
      ],
      [
        'SEARCH resourceChangeIndex USING COVERING INDEX resource_change_live ((lastIndex,modelName,resourceId)>(?,?,?) AND lastIndex<?)',
      ],
      [
        'SEARCH resourceChangeIndex USING INDEX resource_change_page (lastIndex>?)',
      ],
      [
        'SEARCH resourceChangeIndex USING INDEX resource_change_page (lastIndex>?)',
      ],
    ]);
  });
});

it('withholds a captured page if access is revoked during the read', async () => {
  const { repo, admission } = view(aggregateId);
  vi.spyOn(AggregateVersionRepo.prototype, 'checkSessionAccess')
    .mockResolvedValueOnce({
      result: { _tag: 'Success', success: 1 },
      telemetry: emptyTelemetryBatch(),
    })
    .mockResolvedValueOnce({
      result: { _tag: 'Success', success: null },
      telemetry: emptyTelemetryBatch(),
    });
  const { result } = await repo.readResourceChanges(admission, {
    afterIndex: null,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-revoked' },
  });
});

it('refuses to widen a confirmed view or reuse another identity at the same checkpoint', async () => {
  const { repo, admission } = view(aggregateId);
  const narrow = {
    ...admission,
    aggregateSessionLock: {
      ...aggregateSessionLock,
      models: { organization: aggregateSessionLock.models.organization! },
    },
  };
  const page = (await repo.readResourceChanges(narrow, { afterIndex: null }))
    .result;
  if (page._tag === 'Failure' || !page.success.checkpoint) {
    expect.fail('Expected one complete page');
  }
  expect(page.success.rows).toMatchObject([
    { modelName: 'organization', resourceId: 'org_one' },
  ]);
  const base = {
    afterIndex: page.success.checkpoint.aggregateIndex,
    dispositionChainHash: page.success.checkpoint.dispositionChainHash,
    view: page.success.view,
  };
  const bob = view(aggregateId, 'bob');
  await initializeFromRead(bob);
  for (const [label, owner, subject] of [
    ['wider lock', repo, admission],
    [
      'different identity',
      bob.repo,
      { ...bob.admission, aggregateSessionLock: narrow.aggregateSessionLock },
    ],
  ] as const) {
    const { result } = await owner.readResourceChanges(subject, base);
    expect(result, label).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-resource-view-mismatch' },
    });
  }
});

it('counts the actual terminal envelope and refuses an indivisible oversized selection row', async () => {
  const { key, repo, admission } = view(aggregateId);
  const narrow = {
    ...admission,
    aggregateSessionLock: {
      ...aggregateSessionLock,
      models: { organization: aggregateSessionLock.models.organization! },
    },
  };
  const initial = (await repo.readResourceChanges(narrow, { afterIndex: null }))
    .result;
  if (initial._tag === 'Failure' || !initial.success.checkpoint) {
    expect.fail('Expected an initial checkpoint');
  }
  const request = {
    afterIndex: 1,
    dispositionChainHash: initial.success.checkpoint.dispositionChainHash,
    view: initial.success.view,
  };
  // A second seed is refused. Its empty delta still gives us a later head.
  const chain = env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(aggregateChainNameUtils.makeName(key)),
  );
  const { result } = await chain.admitDirectCommand({
    command: {
      ...release,
      aggregateId,
      origin: 'direct',
      commandName: 'seed',
      contractVersion: 1,
      payload: '{}',
    },
  });
  expect(result).toMatchObject({ success: { aggregateIndex: 2 } });
  await chain.executeCommandsThrough(2);
  await expect
    .poll(
      async () =>
        (await repo.readResourceChanges(narrow, { afterIndex: null })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: { checkpoint: { aggregateIndex: 2 } },
    });
  await runInDurableObject(repo, async (instance, { storage }) => {
    // Repeating this key in a cursor would cost more than the entire page.
    const id = 'org_' + 'z'.repeat(524288);
    storage.sql.exec(
      "INSERT INTO resourceChangeIndex (modelName,resourceId,lastIndex,deleted) VALUES ('organization',?,2,1)",
      id,
    );
    const terminal = (await instance.readResourceChanges(narrow, request))
      .result;
    if (terminal._tag === 'Failure') expect.fail(terminal.failure.code);
    expect(terminal.success.checkpoint?.aggregateIndex).toBe(2);
    expect(terminal.success.rows[0]?.resourceId).toBe(id);
    expect(
      new TextEncoder().encode(JSON.stringify(terminal.success)).length,
    ).toBeLessThanOrEqual(1048576);
    storage.sql.exec(
      'UPDATE resourceChangeIndex SET resourceId = ? WHERE deleted = 1',
      'org_' + '"'.repeat(524288),
    );
    const oversized = (await instance.readResourceChanges(narrow, request))
      .result;
    expect(oversized).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-resource-too-large' },
    });
  });
});

it('rejects a revoked admission before activating a cold Actor', async () => {
  const { repo, admission } = view(aggregateId, 'bob');
  vi.spyOn(
    AggregateVersionRepo.prototype,
    'checkSessionAccess',
  ).mockResolvedValueOnce({
    result: { _tag: 'Success', success: null },
    telemetry: emptyTelemetryBatch(),
  });
  const { result } = await repo.readResourceChanges(admission, {
    afterIndex: null,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-revoked' },
  });
  await runInDurableObject(repo, (_instance, { storage }) => {
    expect(
      storage.sql
        .exec("SELECT name FROM sqlite_master WHERE name = 'actorEnrollment'")
        .toArray(),
    ).toEqual([]);
  });
});

it('withholds rows while the Actor is behind the access checkpoint', async () => {
  const { repo, admission } = view(aggregateId);
  vi.spyOn(
    AggregateVersionRepo.prototype,
    'checkSessionAccess',
  ).mockResolvedValueOnce({
    result: { _tag: 'Success', success: 2 },
    telemetry: emptyTelemetryBatch(),
  });
  const { result } = await repo.readResourceChanges(admission, {
    afterIndex: null,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-initializing' },
  });
});

it('advances an empty net batch without accepting an intermediate checkpoint', async () => {
  const projection = view(aggregateId);
  const { key, repo, admission, read, snapshot } = projection;
  const first = await read({ afterIndex: null });
  const base = await read({ cursor: first.cursor! });
  const hash1 = base.checkpoint!.dispositionChainHash;
  const history = env.AGGREGATE_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateVersionChainNameUtils.makeName(key)),
  );
  await connect(projection);
  await expect
    .poll(() =>
      runInDurableObject(
        history,
        ({ db, schema }) =>
          db.select().from(schema.actorVersionRepoFanoutSubscribers).all()
            .length,
      ),
    )
    .toBe(1);
  const hash2 = advanceDispositionChainHash({
    aggregateIndex: 2,
    commandId: 'cmd_02',
    previousDispositionChainHash: hash1,
    outcome,
  });
  const hash3 = advanceDispositionChainHash({
    aggregateIndex: 3,
    commandId: 'cmd_03',
    previousDispositionChainHash: hash2,
    outcome,
  });
  const { result } = await history.appendEvaluatedCommands({
    commands: [
      {
        ...evaluation,
        id: 'cmd_02',
        aggregateIndex: 2,
        dispositionChainHash: hash2,
        operations: [
          {
            ...repository,
            resourceId: 'rep_201',
            operationName: 'create',
            operationIndex: 0,
            body: JSON.stringify({
              attributes: { ownerId: 'org_one', name: '201' },
            }),
          },
        ],
      },
      {
        ...evaluation,
        id: 'cmd_03',
        aggregateIndex: 3,
        dispositionChainHash: hash3,
        operations: [
          {
            ...repository,
            resourceId: 'rep_201',
            operationName: 'delete',
            operationIndex: 0,
            body: '{}',
          },
        ],
      },
    ],
  });
  expect(result._tag).toBe('Success');
  await expect.poll(async () => (await snapshot()).aggregateIndex).toBe(3);
  const end = await read({
    afterIndex: 1,
    dispositionChainHash: hash1,
    view: base.view!,
  });
  expect(end.rows).toEqual([]);
  expect(end.checkpoint).toEqual({
    aggregateIndex: 3,
    dispositionChainHash: hash3,
  });
  for (const [label, binding] of [
    ['before', base.view!],
    ['after', end.view!],
  ] as const) {
    const reply = await repo.readResourceChanges(admission, {
      afterIndex: 2,
      dispositionChainHash: hash2,
      view: binding,
    });
    expect(reply.result, label).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-resource-view-mismatch' },
    });
  }
});
