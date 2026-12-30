import { makeActor } from '@zerospin/core/actor/makeActor';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { isContractFinalized } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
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
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { expect, it, vi } from 'vitest';

import { prepareAggregateReplaySource } from '../../src/aggregateReplayAdapter/prepareAggregateReplaySource.ts';
import type { IEvaluatedAggregateCommand } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { AggregateVersionChains } from '../../src/repoServices/AggregateVersionChains.ts';
import { ServiceChains } from '../../src/repoServices/ServiceChains.ts';
import { ServiceVersionChains } from '../../src/repoServices/ServiceVersionChains.ts';
import { prepareServiceReplaySource } from '../../src/serviceReplayAdapter/prepareServiceReplaySource.ts';
import type { IEvaluatedServiceCommand } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { serviceVersionRepoDbConfig } from '../../src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { reserveBatch } from '../aggregate-time/reserveBatchV1.ts';
import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const models = { reservation: reservationV1 };
const queries = makeQueryDbVersion({ models });
const selections = { reservation: queries.findMany(reservationV1) };
const authentication = {
  identity: makeIdentity({ userId: primitives.text() }),
  credentialsSchema: Schema.String,
  authenticate: ({ credentials }: { credentials: string }) =>
    Effect.succeed({ identity: { userId: credentials }, claims: {} }),
};
const config = { systemName: 'store', systemSpecHash: undefined };
const admitted = {
  id: 'cmd_reservation',
  kind: 'actor',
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

it('executes the Aggregate Actor command in both builds and replays after trusted withdrawal', async () => {
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    version: 1,
    db: queries,
    selections,
    authentication,
    contracts: { reserveBatch },
  });
  const declaration = {
    definition: { name: 'account' },
    version: 1,
    models,
    actors: { member },
  } as const;
  const withoutGrant = makeAggregate(declaration);
  const withGrant = makeAggregate({
    ...declaration,
    contracts: { reserveBatch },
  });
  const withoutSpec = decodeReleaseSpec(makeReleaseSpec(withoutGrant));
  const withSpec = decodeReleaseSpec(makeReleaseSpec(withGrant));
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
  for (const release of [withoutGrant, withGrant]) {
    const runtime = configureOwnerReleaseRuntime(config, release);
    const { managedRuntime } = runtime;
    try {
      const aggregates = { account: { releases: { 1: release } } };
      const system = makeSystem({ name: config.systemName, aggregates });
      const accepted = decodeSystemSpec(makeSystemSpec({ system }));
      expect(makeSystemSpec({ system: runtime.system })).toEqual(accepted);
      expect(
        accepted.aggregates.account?.releases[1]?.trustedContracts,
      ).toEqual(release === withGrant ? { reserveBatch: 1 } : {});
      const evaluated = await managedRuntime.runPromise(
        Effect.gen(function* () {
          const db = yield* provisionAggregate;
          const evaluated = yield* finalizeCommand({
            db,
            key,
            command: {
              ...admitted,
              ...key,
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
      if (release === withGrant) original = evaluated;
    } finally {
      await managedRuntime.dispose();
    }
  }
  const command =
    original ?? expect.fail('Expected the dual-granted V1 command');
  const withdrawn = upgradeAggregate({
    rebuildFrom: withGrant,
    version: 2,
    contracts: { reserveBatch: null },
  });
  expect(withdrawn.actors.member.contracts.reserveBatch).toBe(reserveBatch);
  const { system, managedRuntime } = configureOwnerReleaseRuntime(
    config,
    withdrawn,
  );
  expect(makeSystemSpec({ system }).aggregates.account?.releases).toEqual({
    2: expect.objectContaining({
      contracts: { reserveBatch: 1 },
      trustedContracts: {},
    }),
  });

  const replayKey = { ...key, aggregateVersion: 2 };
  const prepareReplayPayload = vi.fn(async () => {
    const prepared = prepareAggregateReplaySource(withGrant, {
      command,
      finalizedAt: command.outcome.finalizedAt,
      receivingActorVersion: member.version,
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

it('executes the Service Actor command in both builds and replays after trusted withdrawal', async () => {
  const member = makeActor({
    definition: defineServiceActor({ name: 'member' }),
    version: 1,
    db: queries,
    selections,
    authentication,
    contracts: { createReservation: createReservationV1 },
  });
  const declaration = {
    definition: { name: 'reservations' },
    version: 1,
    models,
    actors: { member },
  } as const;
  const withoutGrant = makeService(declaration);
  const withGrant = makeService({
    ...declaration,
    contracts: { createReservation: createReservationV1 },
  });
  const withoutSpec = decodeReleaseSpec(makeReleaseSpec(withoutGrant));
  const withSpec = decodeReleaseSpec(makeReleaseSpec(withGrant));
  if (!('service' in withSpec)) expect.fail('Expected a Service ReleaseSpec');
  expect(withSpec.service.trustedContracts).toEqual({ createReservation: 1 });
  expect(withoutSpec).toEqual({
    ...withSpec,
    service: { ...withSpec.service, trustedContracts: {} },
  });
  expect(() =>
    configureOwnerReleaseRuntime(
      config,
      withGrant,
      new Map([['different-grants', withoutGrant]]),
    ),
  ).toThrow('Service build declarations do not match the configured release');
  expect(isContractFinalized(createReservationV1)).toBe(false);

  const key = {
    systemId: config.systemName,
    serviceName: 'reservations',
    serviceVersion: 1,
  };
  let original: IEvaluatedServiceCommand | undefined;
  for (const release of [withoutGrant, withGrant]) {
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
      ).toEqual(release === withGrant ? { createReservation: 1 } : {});
      const evaluated = await managedRuntime.runPromise(
        Effect.gen(function* () {
          const db = yield* provisionService;
          const evaluated = yield* executeCommand({
            db,
            key,
            command: {
              ...admitted,
              ...key,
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
      if (release === withGrant) original = evaluated;
    } finally {
      await managedRuntime.dispose();
    }
  }
  const command =
    original ?? expect.fail('Expected the dual-granted V1 command');
  const withdrawn = upgradeService({
    rebuildFrom: withGrant,
    version: 2,
    contracts: { createReservation: null },
  });
  expect(withdrawn.actors.member.contracts.createReservation).toBe(
    createReservationV1,
  );
  const { system, managedRuntime } = configureOwnerReleaseRuntime(
    config,
    withdrawn,
  );
  expect(makeSystemSpec({ system }).services.reservations?.releases).toEqual({
    2: expect.objectContaining({
      contracts: { createReservation: 1 },
      trustedContracts: {},
    }),
  });

  const replayKey = { ...key, serviceVersion: 2 };
  const prepareServiceReplayInput = vi.fn(async () => {
    const prepared = prepareServiceReplaySource(withGrant, {
      command,
      finalizedAt: command.outcome.finalizedAt,
      receivingActorVersion: member.version,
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
  const definition = defineServiceContract('sendMessage');
  const contract = makeContract({ definition, version: 1, payload: {} });
  const lookalike = makeContract({ definition, version: 1, payload: {} });
  const member = makeActor({
    definition: defineServiceActor({ name: 'member' }),
    version: 1,
    db: makeQueryDbVersion({ models: {} }),
    selections: {},
    authentication,
    contracts: { sendMessage: contract },
  });
  const release = makeService({
    definition: { name: 'inbox' },
    version: 1,
    models: {},
    actors: { member },
    contracts: { sendMessage: lookalike },
  });

  expect(() => configureOwnerReleaseRuntime(config, release)).toThrow(
    'Conflicting canonical contract sendMessage',
  );
  expect(isContractFinalized(contract)).toBe(false);
  expect(isContractFinalized(lookalike)).toBe(false);
});
