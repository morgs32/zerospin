import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { System } from '@zerospin/core/system/System';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { materializeCommandTx } from '@zerospin/owner-release-worker/ServiceVersionRepo/materializeCommandTx';
import type { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import type { IServiceCommandOccurrence } from '../../src/ServiceChain/types.ts';
import {
  reservationWorkEvaluations,
  resetReservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { reservationsV1 } from '../declarations/services/reservationsV1.ts';
import { testIn } from '../workerdProject.ts';

import { workAdapter } from './performReservationWorkV2.ts';
import { reservationsV2 } from './reservationsV2.ts';
import config, { system } from './system.ts';
import { workSourceV2 } from './workSourceV2.ts';
import { workSourceV3 } from './workSourceV3.ts';

const runtime = config.managedRuntime;
const it = testIn('service-adapter-failures');
const testV1 = testIn('service-adapter-failures-v1');

beforeEach(async () => {
  resetReservationWorkEvaluations();
  resetRecordReservationWork();
  const catalog = env.SYSTEM_REPO.getByName('system');
  const { result } = await catalog.registerSystemSpec({
    spec: makeSystemSpec({ system }),
  });
  expect(result._tag).toBe('Success');
});
afterEach(() => reset());

async function openRepo(version: number) {
  const repo = env.SERVICE_VERSION_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/${version}`,
  );
  await repo.awaitStartup();
  return repo;
}
function readMaterialization({
  db,
  schema,
}: Pick<ServiceVersionRepo, 'db' | 'schema'>) {
  return {
    resources: db.select().from(reservation.drizzleSchema).all(),
    head: db.select().from(schema.materializationHead).all(),
    changes: db.select().from(schema.resourceChangeIndex).all(),
    outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
  };
}

const reservationInput = {
  reservationId: 'rsv_replay',
  expiresAt: 60_000,
} as const;
const command = {
  id: 'cmd_replay',
  kind: 'system',
  origin: 'system',
  commandName: 'createReservation',
  contractVersion: 1,
  payload: JSON.stringify(reservationInput),
  serviceName: 'reservations',
  serviceVersion: 1,
  serviceIndex: 1,
  outcome: {
    finalizedAt: new Date(1000),
    _tag: 'Success',
    success: null,
  },
} as const satisfies IServiceCommandOccurrence;
const actor = {
  kind: 'actor',
  origin: 'session',
  actorName: 'operator',
  actorVersion: 1,
  claims: { identity: { userId: 'one' }, claims: { department: 'billing' } },
  actorAccess: { _tag: 'Authorized', access: {} },
  nodeId: 'node_replay',
  sessionName: 'operator',
  sessionId: 'sesn_replay',
  sessionIndex: 1,
  pushIndex: 1,
} as const;
const workPayload = { ...reservationInput, mode: 'success' } as const;
const work = {
  commandName: 'performReservationWork',
  payload: JSON.stringify(workPayload),
};
const observation = {
  commandName: 'recordReservationObservation',
  payload: JSON.stringify({
    payload: { reservationId: 'rsv_replay' },
    outcome: { _tag: 'Success', success: null, recordedAt: new Date(1000) },
  }),
};

const unsupportedContract = { code: 'service-contract-unsupported' };
const createRefused = { code: 'reservation-create-refused' };
const guard = {
  payload: JSON.stringify({ ...reservationInput, expiresAt: -1 }),
};
const program = {
  payload: JSON.stringify({ ...reservationInput, expiresAt: -2 }),
};
it.each([
  [
    'missing local contract',
    {
      kind: 'agent',
      agentName: 'expiry',
      agentVersion: 1,
      pushIndex: 1,
      commandName: 'observeReservationExpiry',
      payload: JSON.stringify({ resourceId: 'rsv_replay', dueAt: 60_000 }),
    },
    unsupportedContract,
  ],
  ['disconnected lineage', work, unsupportedContract],
  ['guard', guard, { ...createRefused, message: 'Guard refused replay' }],
  [
    'program',
    program,
    { ...createRefused, message: 'Destination refused reservation' },
  ],
] as const)(
  'retains %s as a release-local refusal and continues replay',
  async (_, change, failure) => {
    await runInDurableObject(await openRepo(2), async instance => {
      const { db, key, repoAlarms } = instance;
      const replay = {
        key,
        commitWithRecovery: repoAlarms.commitWithRecovery,
        serviceRelease: reservationsV2,
        mode: 'replay',
        retainedCommand: null,
      } as const;
      const refused = await runtime.runPromise(
        materializeCommandTx(db, { ...replay, row: { ...command, ...change } }),
      );
      expect(refused).toMatchObject({
        operations: [],
        outcome: {
          finalizedAt: command.outcome.finalizedAt,
          _tag: 'Failure',
          failure,
        },
      });
      expect(reservationWorkEvaluations).toBe(0);
      expect(recordReservationWorkRequests).toEqual([]);
      const { head, outbox, resources, changes } =
        readMaterialization(instance);
      expect(resources).toEqual([]);
      expect(changes).toEqual([]);
      expect(head).toMatchObject([
        {
          serviceIndex: 1,
          dispositionChainHash: refused!.dispositionChainHash,
        },
      ]);
      expect(outbox.map(row => JSON.parse(row.outcome))).toEqual([
        JSON.parse(JSON.stringify(refused!.outcome)),
      ]);
      const next = await runtime.runPromise(
        materializeCommandTx(db, {
          ...replay,
          row: {
            ...command,
            id: 'cmd_next',
            serviceIndex: 2,
            outcome: { ...command.outcome, finalizedAt: new Date(2000) },
          },
        }),
      );
      expect(next?.outcome._tag).toBe('Success');
      expect(readMaterialization(instance)).toMatchObject({
        resources: [{ id: 'rsv_replay' }],
        head: [{ serviceIndex: 2 }],
      });
    });
  },
);

it('replays the exact withdrawn Actor grant while System uses its new contract', async () => {
  await runInDurableObject(await openRepo(2), async instance => {
    const { db, key, repoAlarms } = instance;
    const replay = {
      key,
      commitWithRecovery: repoAlarms.commitWithRecovery,
      serviceRelease: reservationsV2,
      mode: 'replay',
      retainedCommand: null,
    } as const;
    // The System's V2 guard rejects the payload. The originating Actor's V1
    // grant still runs its own contract and creates the reservation.
    const original = { ...command, ...guard };
    const systemEvaluation = await runtime.runPromise(
      materializeCommandTx(db, { ...replay, row: original }),
    );
    expect(systemEvaluation).toMatchObject({
      operations: [],
      outcome: {
        _tag: 'Failure',
        failure: {
          code: 'reservation-create-refused',
          message: 'Guard refused replay',
        },
      },
    });
    const actorEvaluation = await runtime.runPromise(
      materializeCommandTx(db, {
        ...replay,
        row: {
          ...original,
          ...actor,
          id: 'cmd_actor',
          serviceIndex: 2,
        },
      }),
    );
    expect(actorEvaluation).toMatchObject({
      operations: [{ operationName: 'create' }],
      outcome: { _tag: 'Success' },
    });
    expect(readMaterialization(instance)).toMatchObject({
      resources: [{ id: 'rsv_replay' }],
      head: [{ serviceIndex: 2 }],
    });
  });
});

const prepared = {
  _tag: 'Prepared',
  sourceHasExtension: false,
  sourcePayload: reservationInput,
  adaptedPayload: command.payload,
  actorClaims: null,
  downFacts: null,
} as const;
const unsupported = { _tag: 'Unsupported' } as const;
const invalidSource = 'service-contract-version-unsupported';
const invalidGrant = 'command-admission-grant-invalid';
const invalidClaims = 'service-command-claims-invalid';
const invalidPrepared = 'service-replay-prepared-input-invalid';
const forged = { ...prepared, actorClaims: actor.claims };
const claims = {
  ...actor,
  claims: { ...actor.claims, identity: { userId: 42 } },
};
const excess = { ...actor, claims: { ...actor.claims, extra: true } };
const external = { commandName: 'recordReservationWork' };

it.each([
  ['wrong Service', { serviceName: 'other' }, 'service-command-owner-mismatch'],
  ['pending outcome', { outcome: null }, 'service-replay-command-pending'],
  ['zero index', { serviceIndex: 0 }, 'service-execution-gap'],
  ['fractional index', { serviceIndex: 1.5 }, 'service-execution-gap'],
  ['missing predecessor', { serviceIndex: 2 }, 'service-execution-gap'],
  ['empty session', { ...actor, sessionName: '' }, 'service-input-invalid'],
  ['missing source', { commandName: 'unknown' }, invalidSource],
  ['unknown source version', { contractVersion: 9 }, invalidSource],
  ['bad payload', { ...work, payload: '{' }, 'decode-command-payload-failed'],
  ['external contract', external, invalidSource],
  [
    'continuation at its own source position',
    {
      ...observation,
      serviceIndex: 1,
      kind: 'continuation',
      origin: 'external',
      sourceIndex: 1,
      operationIndex: 0,
    },
    'service-input-invalid',
  ],
  ['Actor name', { ...actor, actorName: 'unknown' }, invalidGrant],
  ['Actor version', { ...actor, actorVersion: 99 }, invalidGrant],
  [
    'missing Actor grant',
    { ...actor, actorName: 'auditor', sessionName: 'audit' },
    invalidGrant,
  ],
  ['invalid claims', claims, invalidClaims],
  ['excess claims', excess, invalidClaims],
  ['absent prepared claims', actor, invalidPrepared, prepared],
  ['unexpected prepared claims', {}, invalidPrepared, forged],
  [
    'unsupported with no receiver',
    { ...actor, ...work },
    invalidPrepared,
    unsupported,
  ],
  [
    'unsupported at equal version',
    { contractVersion: 2 },
    invalidPrepared,
    unsupported,
  ],
  ['unsupported at older version', {}, invalidPrepared, unsupported],
] as const)(
  'rejects replay before publication (%s)',
  async (...[_, change, code, preparedReplayInput]) => {
    await runInDurableObject(await openRepo(2), async instance => {
      const replay = {
        key: instance.key,
        commitWithRecovery: instance.repoAlarms.commitWithRecovery,
        serviceRelease: reservationsV2,
        mode: 'replay',
        retainedCommand: null,
      } as const;
      const before = readMaterialization(instance);
      const exit = await runtime.runPromise(
        materializeCommandTx(instance.db, {
          ...replay,
          row: { ...command, ...change },
          preparedReplayInput,
        }).pipe(Effect.exit),
      );
      if (exit._tag === 'Success') expect.fail('Expected replay to stop');
      expect(
        exit.cause.reasons.map(reason =>
          Cause.isFailReason(reason) && isZerospinError(reason.error)
            ? reason.error.code
            : reason._tag,
        ),
      ).toEqual([code]);
      expect(readMaterialization(instance)).toEqual(before);
      expect(reservationWorkEvaluations).toBe(0);
      expect(recordReservationWorkRequests).toEqual([]);
    });
  },
);

it('rejects a fabricated command refusal in an external continuation without advancing past its parent', async () => {
  await runInDurableObject(await openRepo(2), async instance => {
    const replay = {
      key: instance.key,
      commitWithRecovery: instance.repoAlarms.commitWithRecovery,
      serviceRelease: reservationsV2,
      mode: 'replay',
      retainedCommand: null,
    } as const;
    await runtime.runPromise(
      materializeCommandTx(instance.db, { ...replay, row: command }),
    );
    const before = readMaterialization(instance);
    const exit = await runtime.runPromise(
      Effect.exit(
        materializeCommandTx(instance.db, {
          ...replay,
          row: {
            ...command,
            ...observation,
            kind: 'continuation',
            origin: 'external',
            id: 'cmd_child',
            serviceIndex: 2,
            sourceIndex: 1,
            operationIndex: 0,
            payload: JSON.stringify({
              payload: { reservationId: 'rsv_replay' },
              outcome: { _tag: 'AdmissionRefused' },
            }),
          },
        }),
      ),
    );
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: {
        reasons: [
          { _tag: 'Fail', error: { code: 'decode-command-payload-failed' } },
        ],
      },
    });
    expect(readMaterialization(instance)).toEqual(before);
    expect(recordReservationWorkRequests).toEqual([]);
  });
});

it('rejects an original addressed to another release without committing', async () => {
  await runInDurableObject(await openRepo(2), async instance => {
    const before = readMaterialization(instance);
    const exit = await runtime.runPromise(
      materializeCommandTx(instance.db, {
        key: instance.key,
        commitWithRecovery: instance.repoAlarms.commitWithRecovery,
        serviceRelease: reservationsV2,
        row: { ...command, outcome: null },
        mode: 'original',
      }).pipe(Effect.exit),
    );
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: {
        reasons: [
          {
            _tag: 'Fail',
            error: { code: 'service-original-version-mismatch' },
          },
        ],
      },
    });
    expect(readMaterialization(instance)).toEqual(before);
  });
});

// The withdrawal fixture deliberately removes this grant. Replay adapter
// failures need an original release that actually granted each newer version.
const workHistory = makeSystem({
  name: 'reservation-work-history',
  aggregates: {},
  services: {
    reservations: { releases: { 2: workSourceV2, 3: workSourceV3 } },
  },
});
const newer = {
  ...command,
  ...work,
  contractVersion: 2,
  serviceVersion: 2,
};
const original = {
  mode: 'original',
  row: { ...newer, serviceVersion: 1, outcome: null },
} as const;
const replay = { mode: 'replay', retainedCommand: null, row: newer } as const;
const refused = Effect.succeed<typeof DownAdapterRefused>(DownAdapterRefused);
const failures = [
  [
    'missing',
    3,
    Effect.die('Unexpected V2 adapter call'),
    { _tag: 'Fail', error: { code: 'contract-payload-adapter-missing' } },
  ],
  [
    'failed',
    2,
    Effect.fail(makeZerospinError('contract-down-adapter-refused')),
    { _tag: 'Fail', error: { code: 'contract-payload-adapter-failed' } },
  ],
  [
    'invalid output',
    2,
    Effect.succeed({ ...workPayload, expiresAt: 1.5 }),
    {
      _tag: 'Fail',
      error: { code: 'contract-payload-adapter-output-invalid' },
    },
  ],
  [
    'suspending',
    2,
    Effect.promise(() => Promise.resolve(workPayload)),
    { _tag: 'Die', defect: expect.toSatisfy(Cause.isAsyncFiberError) },
  ],
] as const;
testV1(
  'rejects an original bound to an ungranted contract version before adaptation',
  async () => {
    using down = vi.spyOn(workAdapter, 'down');
    await runInDurableObject(await openRepo(1), async instance => {
      const before = readMaterialization(instance);
      const exit = await runtime.runPromise(
        materializeCommandTx(instance.db, {
          key: instance.key,
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          serviceRelease: reservationsV1,
          ...original,
        }).pipe(Effect.exit),
      );
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ _tag: 'Fail', error: { code: invalidSource } }] },
      });
      expect(down).not.toHaveBeenCalled();
      expect(readMaterialization(instance)).toEqual(before);
    });
  },
);

testV1.each(failures)(
  'aborts replay on down adapter error (%s)',
  async (_, contractVersion, response, reason) => {
    using _down = vi.spyOn(workAdapter, 'down').mockReturnValueOnce(response);
    await runInDurableObject(await openRepo(1), async instance => {
      const before = readMaterialization(instance);
      const exit = await runtime.runPromise(
        materializeCommandTx(instance.db, {
          key: instance.key,
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          serviceRelease: reservationsV1,
          ...replay,
          row: {
            ...replay.row,
            contractVersion,
            serviceVersion: contractVersion,
          },
        }).pipe(Effect.provideService(System, workHistory), Effect.exit),
      );
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [reason] },
      });
      expect(reservationWorkEvaluations).toBe(0);
      expect(recordReservationWorkRequests).toEqual([]);
      expect(readMaterialization(instance)).toEqual(before);
    });
  },
);

testV1(
  'retains an explicit down adapter refusal on replay and executes the next command',
  async () => {
    using down = vi.spyOn(workAdapter, 'down').mockReturnValueOnce(refused);
    await runInDurableObject(await openRepo(1), async instance => {
      const { db, key, repoAlarms } = instance;
      const props = {
        key,
        commitWithRecovery: repoAlarms.commitWithRecovery,
        serviceRelease: reservationsV1,
        ...replay,
      };
      const result = await runtime.runPromise(
        materializeCommandTx(db, props).pipe(
          Effect.provideService(System, workHistory),
        ),
      );
      expect(down).toHaveBeenCalledOnce();
      expect(result).toMatchObject({
        operations: [],
        outcome: {
          _tag: 'Failure',
          failure: { code: 'service-contract-unsupported' },
        },
      });
      expect(reservationWorkEvaluations).toBe(0);
      expect(readMaterialization(instance)).toMatchObject({
        resources: [],
        changes: [],
        head: [{ serviceIndex: 1 }],
      });
      const next = await runtime.runPromise(
        materializeCommandTx(db, {
          ...props,
          row: {
            ...newer,
            id: 'cmd_after_refusal',
            serviceIndex: 2,
          },
        }).pipe(Effect.provideService(System, workHistory)),
      );
      expect(next?.outcome._tag).toBe('Success');
      expect(reservationWorkEvaluations).toBe(1);
      expect(readMaterialization(instance)).toMatchObject({
        resources: [{ id: 'rsv_replay', expiresAt: 60_001 }],
        head: [{ serviceIndex: 2 }],
      });
    });
  },
);
