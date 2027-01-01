import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { isContractFinalized } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { finalizeCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommand';
import { readEvaluatedCommand as readAggregateEvaluation } from '@zerospin/owner-release-worker/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand';
import { replayCommand as replayAggregateCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/replayCommands/replayCommand';
import { configureOwnerReleaseRuntime } from '@zerospin/owner-release-worker/ownerReleaseRuntime';
import { executeCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/executeCommand/executeCommand';
import { readEvaluatedCommand as readServiceEvaluation } from '@zerospin/owner-release-worker/ServiceVersionRepo/readEvaluatedCommand';
import { replayCommand as replayServiceCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/replayCommands/replayCommand';
import { prepareAggregateReplaySource } from '@zerospin/system-worker/aggregateReplayAdapter/prepareAggregateReplaySource';
import { aggregateVersionRepoDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoDbConfig';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import { ServiceVersionChains } from '@zerospin/system-worker/repoServices/ServiceVersionChains';
import { prepareServiceReplaySource } from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { assert, expect, it, vi } from 'vitest';

import { checkAdmissionGrant } from '../../../packages/system-worker/src/ownerOperations/admissionGrant.ts';
import { reserveBatch } from '../../../packages/system-worker/tests/aggregate-time/reserveBatchV1.ts';
import { createReservationV1 } from '../../../packages/system-worker/tests/declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { accountMemberV1 } from './executable-release-grants/accountMemberV1.ts';
import { accountV1 } from './executable-release-grants/accountV1.ts';
import { accountV2 } from './executable-release-grants/accountV2.ts';
import { accountWithoutTrustedGrantV1 } from './executable-release-grants/accountWithoutTrustedGrantV1.ts';
import { conflictingInboxV1 } from './executable-release-grants/conflictingInboxV1.ts';
import { conflictingSendMessageV1 } from './executable-release-grants/conflictingSendMessageV1.ts';
import { expireAggregateReservationV1 } from './executable-release-grants/expireAggregateReservationV1.ts';
import { expireServiceReservationV1 } from './executable-release-grants/expireServiceReservationV1.ts';
import { reservationsMemberV1 } from './executable-release-grants/reservationsMemberV1.ts';
import { reservationsV1 } from './executable-release-grants/reservationsV1.ts';
import { reservationsV2 } from './executable-release-grants/reservationsV2.ts';
import { reservationsWithoutTrustedGrantV1 } from './executable-release-grants/reservationsWithoutTrustedGrantV1.ts';
import { sendMessageV1 } from './executable-release-grants/sendMessageV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const models = { reservation: reservationV1 };
const config = { systemName: 'store', systemSpecHash: undefined };
const admitted = {
  id: 'cmd_reservation',
  origin: 'direct',
  actorName: 'member',
  actorVersion: 1,
  claims: { identity: { userId: 'member_one' }, claims: {} },
  contractVersion: 1,
  outcome: null,
} as const;
const replayThrough = async () => ({
  result: { _tag: 'Success' as const, success: undefined },
  telemetry: emptyTelemetryBatch(),
});
const decodeReleaseSpec = Schema.decodeUnknownSync(ReleaseSpecSchema);
const decodeSystemSpec = Schema.decodeUnknownSync(SystemSpecSchema);
const getEvaluatedCommand = async () => ({
  result: { _tag: 'Success' as const, success: null },
  telemetry: emptyTelemetryBatch(),
});
const provisionAggregate = makeProvisionedInMemorySqljsDb({
  dbConfig: makeResourceDbConfig({
    models,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
});
const provisionService = makeProvisionedInMemorySqljsDb({
  dbConfig: makeResourceDbConfig({
    models,
    otherTables: serviceVersionRepoDbConfig.tables,
  }),
});

it.each([
  { owner: 'Aggregate', upgrade: upgradeAggregate, predecessor: accountV2 },
  { owner: 'Service', upgrade: upgradeService, predecessor: reservationsV2 },
])(
  'refuses withdrawing a scheduled registration in the $owner trusted patch',
  ({ upgrade, predecessor }) => {
    expect(() =>
      Reflect.apply(upgrade, undefined, [
        {
          rebuildFrom: predecessor,
          version: 3,
          contracts: { expireReservation: null },
        },
      ]),
    ).toThrow('Cannot remove unknown declaration "expireReservation"');
  },
);

it('preserves Aggregate Actor replay and owner-scheduled expiry after trusted withdrawal', async () => {
  const withoutSpec = decodeReleaseSpec(
    makeReleaseSpec(accountWithoutTrustedGrantV1),
  );
  const withSpec = decodeReleaseSpec(makeReleaseSpec(accountV1));
  if (!('aggregate' in withSpec)) {
    expect.fail('Expected an Aggregate ReleaseSpec');
  }
  expect(withSpec.aggregate.trustedContracts).toEqual({ reserveBatch: 1 });
  expect(withoutSpec).toEqual({
    ...withSpec,
    aggregate: { ...withSpec.aggregate, trustedContracts: {} },
  });

  const key = {
    systemId: config.systemName,
    aggregateId: 'acc_one',
    aggregateName: 'account',
    aggregateVersion: 1,
  };
  let original: IEvaluatedAggregateCommand | undefined;
  for (const release of [accountWithoutTrustedGrantV1, accountV1]) {
    const runtime = configureOwnerReleaseRuntime(config, release);
    const { managedRuntime } = runtime;
    try {
      const aggregates = { account: { releases: { 1: release } } };
      const system = makeSystem({ name: config.systemName, aggregates });
      const accepted = decodeSystemSpec(makeSystemSpec({ system }));
      expect(makeSystemSpec({ system: runtime.system })).toEqual(accepted);
      expect(
        accepted.aggregates.account?.releases[1]?.trustedContracts,
      ).toEqual(release === accountV1 ? { reserveBatch: 1 } : {});
      const evaluated = await managedRuntime.runPromise(
        Effect.gen(function* () {
          const db = yield* provisionAggregate;
          const evaluated = yield* finalizeCommand({
            db,
            key,
            command: {
              ...admitted,
              aggregateId: key.aggregateId,
              aggregateName: key.aggregateName,
              aggregateVersion: key.aggregateVersion,
              commandName: 'reserveBatch',
              payload: '{}',
              aggregateIndex: 1,
            },
            execution: yield* Semaphore.make(1),
            commitWithRecovery: identity,
            replayThrough,
          });
          expect(evaluated).toMatchObject({
            aggregateIndex: 1,
            outcome: { _tag: 'Success', success: null },
          });
          const rows = db.select().from(reservationV1.drizzleSchema).all();
          expect(rows).toHaveLength(65);
          expect(rows).toContainEqual(
            expect.objectContaining({ id: 'rsv_42', expiresAt: 42 }),
          );
          return evaluated;
        }),
      );
      if (release === accountV1) original = evaluated;
    } finally {
      await managedRuntime.dispose();
    }
  }
  assert(original && original.origin !== 'subscription');
  const {
    operations: _operations,
    dispositionChainHash: _hash,
    ...command
  } = original;
  expect(accountV2.contracts).toEqual({});
  expect(accountV2.actors.member.contracts.reserveBatch).toBe(reserveBatch);
  expect(accountV2.scheduledContracts.expireReservation).toBe(
    expireAggregateReservationV1,
  );
  const systemSpec = decodeSystemSpec(
    makeSystemSpec({
      system: makeSystem({
        name: config.systemName,
        aggregates: {
          account: {
            releases: { 1: accountV1, 2: accountV2 },
            scheduleDispatcher: 2,
          },
        },
      }),
    }),
  );
  const { system, managedRuntime } = configureOwnerReleaseRuntime(
    config,
    accountV2,
  );
  expect(makeSystemSpec({ system }).aggregates.account?.releases).toEqual({
    2: expect.objectContaining({
      contracts: { reserveBatch: 1, expireReservation: 1 },
      trustedContracts: {},
    }),
  });

  const replayKey = { ...key, aggregateVersion: 2 };
  const prepareReplayPayload = vi.fn(async () => {
    const prepared = prepareAggregateReplaySource(accountV1, {
      command,
      receivingActorVersion: accountMemberV1.version,
      receivingContractVersion: reserveBatch.version,
    });
    if (prepared._tag === 'Failure') {
      expect.fail('Expected prepared Aggregate replay input');
    }
    return prepared.value;
  });
  await managedRuntime
    .runPromise(
      Effect.gen(function* () {
        const db = yield* provisionAggregate;
        yield* replayAggregateCommand({
          db,
          key: replayKey,
          command,
          execution: yield* Semaphore.make(1),
          commitWithRecovery: identity,
          source: 'pull',
          prepareReplayPayload,
        }).pipe(
          Effect.provideService(AggregateVersionChains, {
            getRepo: vi
              .fn()
              .mockReturnValue(Effect.succeed({ getEvaluatedCommand })),
          }),
        );
        expect(
          yield* readAggregateEvaluation({
            db,
            key: replayKey,
            command,
            aggregateIndex: 1,
          }),
        ).toMatchObject({
          id: command.id,
          aggregateIndex: 1,
          outcome: command.outcome,
        });
        const rows = db.select().from(reservationV1.drizzleSchema).all();
        expect(rows).toHaveLength(65);
        expect(rows).toContainEqual(
          expect.objectContaining({ id: 'rsv_42', expiresAt: 42 }),
        );
        const scheduledCommand = {
          aggregateId: replayKey.aggregateId,
          aggregateName: replayKey.aggregateName,
          aggregateVersion: replayKey.aggregateVersion,
          id: 'cmd_expire',
          origin: 'scheduled',
          commandName: 'expireReservation',
          contractVersion: 1,
          payload: JSON.stringify({ resourceId: 'rsv_42', dueAt: 42 }),
          schedule: { key: 'expiry/rsv_42', sourceIndex: 1 },
          aggregateIndex: 2,
          outcome: null,
        } as const;
        expect(
          yield* Effect.flip(
            checkAdmissionGrant({
              command: {
                ...scheduledCommand,
                hook: 'owner',
                aggregateVersion: 1,
              },
              systemSpec,
            }),
          ),
        ).toMatchObject({ code: 'command-schedule-dispatcher-inactive' });
        yield* checkAdmissionGrant({
          command: { ...scheduledCommand, hook: 'owner' },
          systemSpec,
        });
        const timers = commandScheduleDbConfig.schema.commandSchedules;
        expect(
          db.select().from(timers).where(eq(timers.key, 'expiry/rsv_42')).all(),
        ).toMatchObject([{ sourceIndex: 1, dueAt: 42 }]);
        expect(
          yield* finalizeCommand({
            db,
            key: replayKey,
            command: scheduledCommand,
            execution: yield* Semaphore.make(1),
            commitWithRecovery: identity,
            replayThrough,
          }).pipe(
            Effect.provideService(AggregateChains, {
              getRepo: vi.fn().mockReturnValue(
                Effect.succeed({
                  getAggregateCommand: async () => ({
                    result: { _tag: 'Success', success: scheduledCommand },
                    telemetry: emptyTelemetryBatch(),
                  }),
                }),
              ),
            }),
          ),
        ).toMatchObject({
          ...scheduledCommand,
          outcome: { _tag: 'Success', success: null },
        });
        expect(
          db.select().from(timers).where(eq(timers.key, 'expiry/rsv_42')).all(),
        ).toEqual([]);
        const remaining = db.select().from(reservationV1.drizzleSchema).all();
        expect(remaining).toHaveLength(64);
        expect(remaining).not.toContainEqual(
          expect.objectContaining({ id: 'rsv_42' }),
        );
      }),
    )
    .finally(() => managedRuntime.dispose());
  expect(prepareReplayPayload).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      aggregateIndex: 1,
      commandId: command.id,
      receivingAggregateVersion: 2,
    }),
    expect.any(AbortSignal),
  );
});

it('preserves Service Actor replay and owner-scheduled expiry after trusted withdrawal', async () => {
  const withoutSpec = decodeReleaseSpec(
    makeReleaseSpec(reservationsWithoutTrustedGrantV1),
  );
  const withSpec = decodeReleaseSpec(makeReleaseSpec(reservationsV1));
  if (!('service' in withSpec)) expect.fail('Expected a Service ReleaseSpec');
  expect(withSpec.service.trustedContracts).toEqual({ createReservation: 1 });
  expect(withoutSpec).toEqual({
    ...withSpec,
    service: { ...withSpec.service, trustedContracts: {} },
  });
  expect(() =>
    configureOwnerReleaseRuntime(
      config,
      reservationsV1,
      new Map([['different-grants', reservationsWithoutTrustedGrantV1]]),
    ),
  ).toThrow('Service build declarations do not match the configured release');
  expect(isContractFinalized(createReservationV1)).toBe(false);

  const key = {
    systemId: config.systemName,
    serviceName: 'reservations',
    serviceVersion: 1,
  };
  let original: IEvaluatedServiceCommand | undefined;
  for (const release of [reservationsWithoutTrustedGrantV1, reservationsV1]) {
    const runtime = configureOwnerReleaseRuntime(config, release);
    const { managedRuntime } = runtime;
    try {
      const services = { reservations: { releases: { 1: release } } };
      const system = makeSystem({
        name: config.systemName,
        aggregates: {},
        services,
      });
      const accepted = decodeSystemSpec(makeSystemSpec({ system }));
      expect(makeSystemSpec({ system: runtime.system })).toEqual(accepted);
      expect(
        accepted.services.reservations?.releases[1]?.trustedContracts,
      ).toEqual(release === reservationsV1 ? { createReservation: 1 } : {});
      const evaluated = await managedRuntime.runPromise(
        Effect.gen(function* () {
          const db = yield* provisionService;
          const evaluated = yield* executeCommand({
            db,
            key,
            command: {
              ...admitted,
              serviceName: key.serviceName,
              serviceVersion: key.serviceVersion,
              commandName: 'createReservation',
              payload: JSON.stringify({
                reservationId: 'rsv_one',
                expiresAt: 42,
              }),
              serviceIndex: 1,
            },
            execution: yield* Semaphore.make(1),
            commitWithRecovery: identity,
            replayThrough,
          });
          expect(evaluated).toMatchObject({
            serviceIndex: 1,
            outcome: { _tag: 'Success', success: null },
          });
          expect(
            db.select().from(reservationV1.drizzleSchema).all(),
          ).toMatchObject([{ id: 'rsv_one', expiresAt: 42 }]);
          return evaluated;
        }),
      );
      if (release === reservationsV1) original = evaluated;
    } finally {
      await managedRuntime.dispose();
    }
  }
  assert(original && original.origin !== 'subscription');
  const {
    operations: _operations,
    dispositionChainHash: _hash,
    ...command
  } = original;
  expect(reservationsV2.contracts).toEqual({});
  expect(reservationsV2.actors.member.contracts.createReservation).toBe(
    createReservationV1,
  );
  expect(reservationsV2.scheduledContracts.expireReservation).toBe(
    expireServiceReservationV1,
  );
  const systemSpec = decodeSystemSpec(
    makeSystemSpec({
      system: makeSystem({
        name: config.systemName,
        aggregates: {},
        services: {
          reservations: {
            releases: { 1: reservationsV1, 2: reservationsV2 },
            scheduleDispatcher: 2,
          },
        },
      }),
    }),
  );
  const { system, managedRuntime } = configureOwnerReleaseRuntime(
    config,
    reservationsV2,
  );
  expect(makeSystemSpec({ system }).services.reservations?.releases).toEqual({
    2: expect.objectContaining({
      contracts: { createReservation: 1, expireReservation: 1 },
      trustedContracts: {},
    }),
  });

  const replayKey = { ...key, serviceVersion: 2 };
  const prepareServiceReplayInput = vi.fn(async () => {
    const prepared = prepareServiceReplaySource(reservationsV1, {
      command,
      receivingActorVersion: reservationsMemberV1.version,
      receivingContractVersion: createReservationV1.version,
    });
    if (prepared._tag === 'Failure') {
      expect.fail('Expected prepared Service replay input');
    }
    return {
      result: { _tag: 'Success' as const, success: prepared.value },
      telemetry: emptyTelemetryBatch(),
    };
  });
  await managedRuntime
    .runPromise(
      Effect.gen(function* () {
        const db = yield* provisionService;
        yield* replayServiceCommand({
          db,
          key: replayKey,
          command,
          execution: yield* Semaphore.make(1),
          commitWithRecovery: identity,
          source: 'pull',
        }).pipe(
          Effect.provideService(ServiceVersionChains, {
            getRepo: vi
              .fn()
              .mockReturnValue(Effect.succeed({ getEvaluatedCommand })),
          }),
          Effect.provideService(ServiceChains, {
            getRepo: vi
              .fn()
              .mockReturnValue(Effect.succeed({ prepareServiceReplayInput })),
          }),
        );
        expect(
          yield* readServiceEvaluation({
            db,
            key: replayKey,
            command,
            serviceIndex: 1,
          }),
        ).toMatchObject({
          id: command.id,
          serviceIndex: 1,
          outcome: command.outcome,
        });
        expect(
          db.select().from(reservationV1.drizzleSchema).all(),
        ).toMatchObject([{ id: 'rsv_one', expiresAt: 42 }]);
        const scheduledCommand = {
          serviceName: replayKey.serviceName,
          serviceVersion: replayKey.serviceVersion,
          id: 'cmd_expire',
          origin: 'scheduled',
          commandName: 'expireReservation',
          contractVersion: 1,
          payload: JSON.stringify({ resourceId: 'rsv_one', dueAt: 42 }),
          schedule: { key: 'expiry/rsv_one', sourceIndex: 1 },
          serviceIndex: 2,
          outcome: null,
        } as const;
        expect(
          yield* Effect.flip(
            checkAdmissionGrant({
              command: {
                ...scheduledCommand,
                hook: 'owner',
                serviceVersion: 1,
              },
              systemSpec,
            }),
          ),
        ).toMatchObject({ code: 'command-schedule-dispatcher-inactive' });
        yield* checkAdmissionGrant({
          command: { ...scheduledCommand, hook: 'owner' },
          systemSpec,
        });
        const timers = commandScheduleDbConfig.schema.commandSchedules;
        expect(
          db
            .select()
            .from(timers)
            .where(eq(timers.key, 'expiry/rsv_one'))
            .all(),
        ).toMatchObject([{ sourceIndex: 1, dueAt: 42 }]);
        expect(
          yield* executeCommand({
            db,
            key: replayKey,
            command: scheduledCommand,
            execution: yield* Semaphore.make(1),
            commitWithRecovery: identity,
            replayThrough,
          }).pipe(
            Effect.provideService(ServiceChains, {
              getRepo: vi.fn().mockReturnValue(
                Effect.succeed({
                  getServiceCommand: async () => ({
                    result: { _tag: 'Success', success: scheduledCommand },
                    telemetry: emptyTelemetryBatch(),
                  }),
                }),
              ),
            }),
          ),
        ).toMatchObject({
          ...scheduledCommand,
          outcome: { _tag: 'Success', success: null },
        });
        expect(
          db
            .select()
            .from(timers)
            .where(eq(timers.key, 'expiry/rsv_one'))
            .all(),
        ).toEqual([]);
        expect(db.select().from(reservationV1.drizzleSchema).all()).toEqual([]);
      }),
    )
    .finally(() => managedRuntime.dispose());
  expect(prepareServiceReplayInput).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      serviceIndex: 1,
      commandId: command.id,
      receivingServiceVersion: 2,
    }),
  );
});

it('refuses conflicting native grants before finalizing an isolated release', () => {
  expect(() =>
    configureOwnerReleaseRuntime(config, conflictingInboxV1),
  ).toThrow('Conflicting canonical contract sendMessage');
  expect(isContractFinalized(sendMessageV1)).toBe(false);
  expect(isContractFinalized(conflictingSendMessageV1)).toBe(false);
});
