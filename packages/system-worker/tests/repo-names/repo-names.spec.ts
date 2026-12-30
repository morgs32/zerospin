import { createElement } from 'react';

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@effect/vitest';
import Seed from '@zerospin/cli/dist/commands/seed.js';
import {
  aggregateAgentBindings,
  makeAgentWranglerConfig,
  makeOwnerReleaseWranglerConfig,
  makeWranglerConfig,
  serviceAgentBindings,
} from '@zerospin/cli/dist/makeWranglerConfig.js';
import { seedFn } from '@zerospin/cli/dist/seed/seedFn.js';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { EncodedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { ContractSpecSchema } from '@zerospin/core/contracts/ContractSpecSchema';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import { makeContractSpec } from '@zerospin/core/declaration/makeContractSpec';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { IAggregateAuthentication } from '@zerospin/core/identity/types';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel, upgradeModel } from '@zerospin/core/models/make/makeModel';
import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import { prefixId } from '@zerospin/core/models/prefixId';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
import { RepoTypeSchema } from '@zerospin/core/system/RepoTypeSchema';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { ZerospinConfigSchema } from '@zerospin/core/system/ZerospinConfigSchema';
import type { ISystemApiRpc } from '@zerospin/core/systemApi/ISystemApiRpc';
import { ServiceQuerySchema } from '@zerospin/core/systemApi/ServiceQuerySchema';
import type { IApi } from '@zerospin/core/utils/getApi/getApi';
import { makeSystemApi } from '@zerospin/core/utils/getSystemApi/makeSystemApi';
import { encodeError, makeZerospinError } from '@zerospin/error';
import { encodeShape, primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import * as Schema from 'effect/Schema';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeEach, expectTypeOf, vi } from 'vitest';

import { receiptsServiceReleaseV1 as receipts } from '../../../core/tests/fixtures/receipts/receiptsServiceReleaseV1.ts';
import { receiptV1 } from '../../../core/tests/fixtures/receipts/receiptV1.ts';
import { sendExternalReceiptV1 } from '../../../core/tests/fixtures/receipts/sendExternalReceiptV1.ts';
import { aggregateActorVersionRepoNameUtils as aggregateActors } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { aggregateAgentRepoMigratableDORepoConfig } from '../../src/AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.ts';
import { aggregateVersionRepoNameUtils as versions } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { validateAggregateSessionLock } from '../../src/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.ts';
import { serviceActorVersionRepoNameUtils as serviceActors } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceAgentRepoMigratableDORepoConfig } from '../../src/ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.ts';
import type { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { serviceExpiryV1 } from '../declarations/agents/serviceExpiryV1.ts';
import { accountV1 } from '../declarations/aggregates/accountV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';
import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { limitedV1 } from './projected/limitedV1.ts';
import { limitedV2 } from './projected/limitedV2.ts';
import {
  definition as recordDefinition,
  recordReservationV1,
} from './projected/recordReservationV1.ts';
import { reservationObservationV1 } from './projected/reservationObservationV1.ts';
import { reservationV2 } from './projected/reservationV2.ts';

it('keeps original Service delivery off shared release handles', () => {
  type IOrdinaryRepo = Effect.Success<ReturnType<typeof getServiceVersionRepo>>;
  type IReleaseWorker = NonNullable<
    Cloudflare.Env[`ZEROSPIN_RELEASE_${string}`]
  >;
  type IHostedDispatch = NonNullable<
    Cloudflare.Env['ZEROSPIN_HOSTED_SERVICE_DISPATCH']
  >;
  type IColocatedRepo = ReturnType<
    Cloudflare.IDORepoNamespaces['SERVICE_VERSION_REPO']['getByName']
  >;

  expectTypeOf<IOrdinaryRepo>().not.toHaveProperty('executeCommandSubscriber');
  expectTypeOf<IReleaseWorker>().not.toHaveProperty('deliverServiceCommands');
  expectTypeOf<IHostedDispatch>().not.toHaveProperty('deliverServiceCommands');
  expectTypeOf<IOrdinaryRepo>().not.toHaveProperty('deliverCommands');
  expectTypeOf<IColocatedRepo>().not.toHaveProperty('executeCommandSubscriber');
  expectTypeOf<
    ReturnType<Cloudflare.Env['SERVICE_VERSION_REPO']['getByName']>
  >().not.toHaveProperty('executeCommandSubscriber');
  expectTypeOf<IOrdinaryRepo['readEvaluatedCommand']>().toBeCallableWith({
    serviceIndex: 1,
  });
});

describe('Worker bindings', () => {
  const config = makeConfig({
    system: makeSystem({ name: 'bindings', aggregates: {} }),
  });
  afterAll(() => config.managedRuntime.dispose());
  const props = {
    config,
    main: 'worker.ts',
    configModulePath: 'zerospin.config.ts',
  };
  const production = {
    ...props,
    environment: 'production' as const,
    instanceId: 'test',
  };
  const stable = makeWranglerConfig(production);

  function namespaces(classes: Record<string, string>) {
    return Object.keys(classes).map(name => ({
      name,
      class_name: classes[name]!,
    }));
  }
  const shared = namespaces({
    SYSTEM_REPO: 'SystemRepo',
    AGGREGATE_CHAIN: 'AggregateChain',
    SERVICE_CHAIN: 'ServiceChain',
  });
  const roots = [
    ...shared,
    ...namespaces({
      AGGREGATE_ACTOR_CHAIN: 'AggregateActorChain',
      AGGREGATE_ACTOR_COMMAND_ARCHIVE: 'AggregateActorCommandArchive',
      AGGREGATE_ACTOR_EXPOSED_ARCHIVE: 'AggregateActorExposedArchive',
      SERVICE_ACTOR_CHAIN: 'ServiceActorChain',
      SERVICE_ACTOR_COMMAND_ARCHIVE: 'ServiceActorCommandArchive',
      SERVICE_ACTOR_EXPOSED_ARCHIVE: 'ServiceActorExposedArchive',
    }),
  ];
  const aggregate = namespaces({
    AGGREGATE_VERSION_REPO: 'AggregateVersionRepo',
    AGGREGATE_VERSION_CHAIN: 'AggregateVersionChain',
    AGGREGATE_VERSION_ARCHIVE: 'AggregateVersionArchive',
    AGGREGATE_ACTOR_VERSION_REPO: 'AggregateActorVersionRepo',
  });
  const service = namespaces({
    SERVICE_VERSION_REPO: 'ServiceVersionRepo',
    SERVICE_VERSION_CHAIN: 'ServiceVersionChain',
    SERVICE_VERSION_ARCHIVE: 'ServiceVersionArchive',
    SERVICE_ACTOR_VERSION_REPO: 'ServiceActorVersionRepo',
  });
  const aggregateAgents = namespaces({
    AGGREGATE_AGENT_REPO: 'AggregateAgentRepo',
  });
  const serviceAgents = namespaces({
    SERVICE_AGENT_REPO: 'ServiceAgentRepo',
  });
  const all = [
    ...roots,
    ...aggregate,
    ...service,
    ...aggregateAgents,
    ...serviceAgents,
  ];
  const remote = shared.map(binding => ({
    ...binding,
    script_name: 'test--bindings-zerospin',
  }));
  it('covers the complete Repo registry', () => {
    expect(RepoTypeSchema.literals.toSorted()).toEqual(
      all.map(binding => binding.class_name).sort(),
    );
  });
  it.each([
    { environment: 'dev', bindings: all, vars: {}, metadata: undefined },
    {
      environment: 'production',
      bindings: roots,
      vars: {
        ZEROSPIN_SYSTEM_SPEC_HASH: '',
        ZEROSPIN_STORAGE_LAYOUT: SYSTEM_WORKER_STORAGE_LAYOUT,
      },
      metadata: { binding: 'ZEROSPIN_VERSION_METADATA' },
    },
  ] as const)(
    'places System Repo namespaces in $environment',
    ({ environment, bindings, vars, metadata }) => {
      const generated = makeWranglerConfig({ ...production, environment });
      expect(generated.durable_objects.bindings).toHaveLength(bindings.length);
      expect(generated.durable_objects.bindings).toEqual(
        expect.arrayContaining(bindings),
      );
      expect(generated.exports).toEqual(
        Object.fromEntries(
          bindings.map(({ class_name }) => [
            class_name,
            { type: 'durable-object', storage: 'sqlite' },
          ]),
        ),
      );
      expect(generated.vars).toEqual({
        ZEROSPIN_ENVIRONMENT: environment,
        ZEROSPIN_SYSTEM_NAME: 'bindings',
        ...vars,
      });
      expect(generated.version_metadata).toEqual(metadata);
    },
  );
  it.each([
    ['account', aggregateAgentBindings, aggregateAgents],
    ['reservations', serviceAgentBindings, serviceAgents],
  ] as const)('isolates %s Agent namespaces', (name, localBindings, local) => {
    const agent = makeAgentWranglerConfig({
      stable,
      name,
      localBindings,
      main: 'agent.js',
      application: undefined,
    });
    expect(agent.name).toBe(name);
    expect(agent.durable_objects.bindings).toHaveLength(
      local.length + remote.length,
    );
    expect(agent.durable_objects.bindings).toEqual(
      expect.arrayContaining([...local, ...remote]),
    );
    expect(Object.keys(agent.exports).sort()).toEqual(
      local.map(binding => binding.class_name).sort(),
    );
  });
  it.each([
    [{ aggregateName: 'account', aggregateVersion: 1 }, aggregate],
    [{ serviceName: 'reservations', serviceVersion: 1 }, service],
  ] as const)('pins %j namespaces and router', (release, local) => {
    const owner = makeOwnerReleaseWranglerConfig({
      stable,
      release,
      main: 'owner.js',
      application: undefined,
    });
    const actorChain =
      'aggregateName' in release
        ? { name: 'AGGREGATE_ACTOR_CHAIN', class_name: 'AggregateActorChain' }
        : { name: 'SERVICE_ACTOR_CHAIN', class_name: 'ServiceActorChain' };
    expect(owner.durable_objects.bindings).toHaveLength(
      local.length + remote.length + 1,
    );
    expect(owner.durable_objects.bindings).toEqual(
      expect.arrayContaining([
        ...local,
        ...remote,
        { ...actorChain, script_name: stable.name },
      ]),
    );
    expect(Object.keys(owner.exports).sort()).toEqual(
      local.map(binding => binding.class_name).sort(),
    );
    expect(owner.services).toContainEqual({
      binding: 'INSTANCE_ROUTER',
      service: stable.name,
      entrypoint: 'InstanceRouter',
      props: release,
    });
    expect(owner.vars.ZEROSPIN_OWNER_RELEASE).toEqual(release);
    expect(owner).not.toHaveProperty('alias.config');
  });
  const wrangler = {
    r2_buckets: [{ binding: 'BUCKET', bucket_name: 'attachments' }],
    send_email: [{ name: 'EMAIL' }],
    vars: { FROM: 'example@example.com' },
  };
  it('passes application bindings only to development and execution hosts', () => {
    const application = { ...config, wrangler };
    expect(
      makeWranglerConfig({ ...props, config: application, environment: 'dev' }),
    ).toMatchObject({
      ...wrangler,
      vars: { ...wrangler.vars, ZEROSPIN_ENVIRONMENT: 'dev' },
    });
    const generated = makeWranglerConfig({
      ...production,
      config: application,
    });
    expect(generated.alias).toBeUndefined();
    expect(generated).not.toHaveProperty('r2_buckets');
    expect(generated).not.toHaveProperty('send_email');
    expect(generated.vars).not.toHaveProperty('FROM');
    expect(
      makeOwnerReleaseWranglerConfig({
        stable: generated,
        release: { aggregateName: 'account', aggregateVersion: 1 },
        main: 'owner.js',
        application: wrangler,
      }),
    ).toMatchObject(wrangler);
  });

  it.each(['main', 'routes', 'workers_dev', 'preview_urls'])(
    'refuses the framework field %s',
    field => {
      expect(() =>
        makeWranglerConfig({
          ...production,
          config: { ...config, wrangler: { [field]: false } },
        }),
      ).toThrow(`System Wrangler configuration cannot set "${field}".`);
    },
  );
  const otlp = {
    tracesEndpoint: 'https://example.com',
    logsEndpoint: 'https://example.com',
    samplingRate: 1,
  };
  it.each(['ZEROSPIN_DEV_HISTORY', 'ZEROSPIN_RELEASE_TEST', 'SYSTEM_REPO'])(
    'protects %s from telemetry',
    binding => {
      const telemetry = { otlp: { ...otlp, secretHeaders: { auth: binding } } };
      expect(() =>
        makeWranglerConfig({ ...production, config: { ...config, telemetry } }),
      ).toThrow('Telemetry secret bindings cannot replace framework bindings.');
    },
  );
  it.each([
    ['ZEROSPIN_DEV_HISTORY', { vars: { ZEROSPIN_DEV_HISTORY: 'override' } }],
    [
      'ZEROSPIN_RELEASE_TEST',
      { services: [{ binding: 'ZEROSPIN_RELEASE_TEST' }] },
    ],
    ['BUCKET', { ...wrangler, send_email: [{ name: 'BUCKET' }] }],
    ['TRACE_KEY', { vars: { TRACE_KEY: 'override' } }],
  ] as const)('protects %s from application bindings', (name, wrangler) => {
    const telemetry = {
      otlp: { ...otlp, secretHeaders: { auth: 'TRACE_KEY' } },
    };
    expect(() =>
      makeWranglerConfig({
        ...production,
        config: { ...config, telemetry, wrangler },
      }),
    ).toThrow(
      `System Wrangler binding "${name}" is already in use or reserved.`,
    );
  });
});

describe('Repo names and integer revisions', () => {
  const systemId = 'sys_one';
  const aggregate = {
    systemId,
    aggregateName: 'game',
    aggregateId: 'game_one',
  };
  const service = { systemId, serviceName: 'promotion' };
  const version = { ...aggregate, aggregateVersion: 12 };
  const command = {
    id: 'cmd_integer_version',
    commandName: 'playX',
    payload: '{}',
    contractVersion: 3,
    aggregateId: aggregate.aggregateId,
    aggregateName: aggregate.aggregateName,
    aggregateVersion: 12,
    kind: 'system',
    origin: 'system',
  };
  it('preserves integer versions on the wire', () => {
    expect(
      Schema.decodeUnknownSync(EncodedAggregateCommandSchema)(
        JSON.parse(JSON.stringify(command)),
      ),
    ).toEqual(command);
  });
  const validCommand = Schema.is(EncodedAggregateCommandSchema);
  it.each([0, 1.5, Number.MAX_SAFE_INTEGER + 1, '1'])(
    'refuses invalid version %j',
    invalid => {
      expect(Schema.is(VersionSchema)(invalid)).toBe(false);
      expect(validCommand({ ...command, contractVersion: invalid })).toBe(
        false,
      );
      expect(validCommand({ ...command, aggregateVersion: invalid })).toBe(
        false,
      );
    },
  );
  it.effect('binds the exact Aggregate release', () =>
    Effect.gen(function* () {
      const name = yield* versions.makeName(version);
      expect(name).toBe('avr_sys_one/game_one/game/12');
      expect(yield* versions.parseName(name)).toEqual(version);
    }),
  );
  it.effect('refuses to encode invalid releases', () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.flip(
          versions.makeName({ ...version, aggregateVersion: 0 }),
        ),
      ).toMatchObject({ code: 'repo-key-encode-failed' });
    }),
  );
  it.effect.each([
    'avc_sys_one/game_one/game/12',
    'avr_sys_one/game_one/game',
    'avr_sys_one/game_one/game/01',
    'avr_sys_one/game_one/game/1e0',
    'avr_sys_one/game_one/game/9007199254740992',
  ])('rejects %s', name =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(versions.parseName(name))).toMatchObject({
        code: 'repo-key-decode-failed',
      });
    }),
  );
  it.effect('keeps AggregateAgentRepo independent of release', () =>
    Effect.gen(function* () {
      const { nameUtils } = aggregateAgentRepoMigratableDORepoConfig;
      const key = { ...aggregate, agentName: 'expiry' };
      const name = yield* nameUtils.makeName(key);
      expect(name).toBe('aanr_sys_one/game/game_one/expiry');
      expect(yield* nameUtils.parseName(name)).toEqual(key);
    }),
  );
  it.effect('keeps ServiceAgentRepo independent of release', () =>
    Effect.gen(function* () {
      const { nameUtils } = serviceAgentRepoMigratableDORepoConfig;
      const key = { ...service, agentName: 'expiry' };
      const name = yield* nameUtils.makeName(key);
      expect(name).toBe('sanr_sys_one/promotion/expiry');
      expect(yield* nameUtils.parseName(name)).toEqual(key);
    }),
  );
  const actor = { actorName: 'reader', actorVersion: 2 };
  const users = ['..', 'a/b', 'a%2Fb'];
  it.effect.each([
    ...users.map(userId => ({ userId, aggregateId: aggregate.aggregateId })),
    { userId: 'a/b', aggregateId: 'game_two' },
  ])(
    'binds Aggregate Actor user $userId in $aggregateId',
    ({ userId, aggregateId }) =>
      Effect.gen(function* () {
        const key = {
          ...version,
          ...actor,
          identity: { userId },
          aggregateId,
        };
        const name = yield* aggregateActors.makeName(key);
        expect(
          name.startsWith(`aavr_sys_one/${aggregateId}/game/12/reader/2/`),
        ).toBe(true);
        expect(yield* aggregateActors.parseName(name)).toEqual(key);
      }),
  );
  it.effect(
    'canonicalizes composite Service identities independently of selection bindings',
    () =>
      Effect.gen(function* () {
        const key = { ...service, serviceVersion: 3, ...actor };
        const organization = 'red/sales & east';
        const department = 'team:1';
        const name = yield* serviceActors.makeName({
          ...key,
          identity: { organization, department },
        });
        expect(
          yield* serviceActors.makeName({
            ...key,
            identity: { department, organization },
          }),
        ).toBe(name);
        expect(yield* serviceActors.parseName(name)).toEqual({
          ...key,
          identity: { department, organization },
        });
        expect(
          yield* serviceActors.makeName({ ...key, identity: {} }),
        ).not.toBe(name);
      }),
  );
  it.effect.each(users)('binds Service Actor user %s', userId =>
    Effect.gen(function* () {
      const key = {
        ...service,
        serviceVersion: 3,
        ...actor,
        identity: { userId },
      };
      const name = yield* serviceActors.makeName(key);
      expect(name).toMatch(/^savr_sys_one\/promotion\/3\/reader\/2\//);
      expect(yield* serviceActors.parseName(name)).toEqual(key);
    }),
  );
});

describe('Actor Release specs', () => {
  const viewer = accountV1.actors.viewer;
  const operator = reservationsV1.actors.operator;
  const reservationProps = {
    models: reservationsV1.models,
    contracts: {
      observeReservationExpiry:
        reservationsV1.scheduled.observeReservationExpiry,
    },
    external: reservationsV1.external,
  };
  it('preserves Effect service requirements on extensions and continuations', () => {
    class RequiredService extends Context.Service<
      RequiredService,
      { value: string }
    >()('tests/RequiredService') {}
    const extension = makeAggregateContractExtension(
      accountV1.contracts.receiveCommand,
      {
        models: {},
        operations: {},
        program: () => Effect.service(RequiredService).pipe(Effect.asVoid),
      },
    );
    const continuation = makeContinuation({
      definition: defineServiceContract('typedContinuation'),
      version: 1,
      continues: sendExternalReceiptV1.external.definition,
      models: {},
      operations: {},
      program: () => Effect.service(RequiredService).pipe(Effect.asVoid),
    });
    expectTypeOf<
      Effect.Services<ReturnType<typeof extension.evaluate>>
    >().toEqualTypeOf<RequiredService>();
    expectTypeOf<
      Effect.Services<ReturnType<typeof continuation.evaluate>>
    >().toEqualTypeOf<RequiredService>();
  });
  it('inherits fixed captures and captures only replaced selections', () => {
    const db = makeQueryDbVersion({
      models: {
        reservation: reservationV1,
        agentReservation: agentReservationV1,
      },
    });
    const expression = sql.raw('1 = 1');
    const raw = vi.fn(() => expression);
    const options = { where: { expiresAt: { eq: 1 }, RAW: raw } };
    const selection = db.findMany(reservationV1, options);
    const actor = makeActor({
      definition: defineAggregateActor({ name: 'fixed' }),
      version: 1,
      db,
      exposedModels: db.models,
      session: {},
      authentication: viewer.authentication,
      contracts: {},
      selections: {
        reservation: selection,
        agentReservation: db.findMany(agentReservationV1),
      },
    });
    const original = actor.capturedSelections.reservation;
    const definition = structuredClone(original.definition);
    const query = original.bind({});
    options.where.expiresAt.eq = 2;
    expression.append(sql.raw(' and 0 = 1'));
    raw.mockClear();
    Object.assign(options, { columns: { id: true } });

    const inherited = upgradeActor({
      from: actor,
      version: 2,
      selections: { reservation: selection },
    });
    expect(inherited).not.toBe(actor);
    expect(inherited.selections).not.toBe(actor.selections);
    expect(inherited.capturedSelections.reservation).toBe(original);
    expect(raw).not.toHaveBeenCalled();

    const replaced = upgradeActor({
      from: inherited,
      version: 3,
      selections: {
        reservation: db.findMany(reservationV1, { where: options.where }),
      },
    });
    expect(replaced.capturedSelections.reservation).not.toBe(original);
    expect(replaced.capturedSelections.reservation.bind({}).params).toEqual([
      2,
    ]);
    expect(replaced.capturedSelections.reservation.query.sql).toContain(
      '0 = 1',
    );
    expect(replaced.capturedSelections.agentReservation).toBe(
      actor.capturedSelections.agentReservation,
    );
    expect(actor.version).toBe(1);
    expect(original.definition).toEqual(definition);
    expect(original.bind({})).toEqual(query);
  });

  describe('selection context', () => {
    const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
    const actor = makeActor({
      definition: defineAggregateActor({ name: 'context' }),
      version: 1,
      db,
      exposedModels: db.models,
      session: {},
      authentication: viewer.authentication,
      contracts: {},
      selections: {
        reservation: db.findMany(reservationV1, {
          where: { id: { eq: sql.placeholder('userId') } },
        }),
      },
    });
    const captured = actor.capturedSelections.reservation;
    it('rejects unavailable identity placeholders', () => {
      expect(() =>
        upgradeActor({
          from: actor,
          version: 2,
          selections: {
            reservation: db.findMany(reservationV1, {
              where: { id: { eq: sql.placeholder('department') } },
            }),
          },
        }),
      ).toThrow(/department/);
    });
    it('reuses captures when extending the same models', () => {
      const extendedDb = makeQueryDbVersion({
        models: { ...db.models, agentReservation: agentReservationV1 },
      });
      const extended = upgradeActor({
        from: actor,
        version: 2,
        db: extendedDb,
        exposedModels: extendedDb.models,
        session: {},
        selections: {
          agentReservation: extendedDb.findMany(agentReservationV1),
        },
      });
      expect(extended.capturedSelections.reservation).toBe(captured);
    });
    it('rejects a substituted model with the same name and version', () => {
      const replacement = makeModel({
        definition: defineModel({ name: 'reservation', abbreviation: 'rsv' }),
        version: 1,
        attributes: { expiresAt: primitives.integer() },
        indexes: [],
      });
      const incompatibleDb = makeQueryDbVersion({
        models: { reservation: replacement },
      });
      expect(() =>
        Reflect.apply(upgradeActor, undefined, [
          { from: actor, version: 2, db: incompatibleDb },
        ]),
      ).toThrow('Selection database model reservation differs');
    });
    it('recaptures a replaced selection without changing its original binding', () => {
      const otherDb = makeQueryDbVersion({ models: db.models });
      const rebound = upgradeActor({
        from: actor,
        version: 2,
        db: otherDb,
        selections: { reservation: otherDb.findMany(reservationV1) },
      });
      expect(rebound.capturedSelections.reservation).not.toBe(captured);
      expect(captured.bind({ userId: 'reader' }).params).toEqual(['reader']);
    });
  });
  it('keeps native capabilities and compiles portable metadata through makeSystemSpec', () => {
    const credentialsSchema = Schema.Struct({ userId: Schema.String });
    const authentication = {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema,
      authenticate: props => {
        return Effect.succeed({ identity: props.credentials, claims: {} });
      },
    } satisfies IAggregateAuthentication<typeof credentialsSchema>;
    const authorize = () => Effect.void;
    const aggregate = upgradeActor({
      from: viewer,
      version: 2,
      authentication,
      authorize,
    });
    const service = upgradeActor({ from: operator, version: 2 });
    const versions: readonly [2, 2] = [aggregate.version, service.version];
    expect(versions).toEqual([2, 2]);
    for (const actor of [viewer, operator, aggregate, service]) {
      expect(actor).not.toHaveProperty('spec');
      expect(Object.isFrozen(actor)).toBe(false);
    }
    expect(aggregate.authentication.credentialsSchema).toBe(credentialsSchema);
    expect(aggregate.authentication.authenticate).toBe(
      authentication.authenticate,
    );
    expect(aggregate.authorize).toBe(authorize);
    expect(service.authorize).toBe(operator.authorize);
    expect(Schema.toJsonSchemaDocument(service.claimsSchema)).toEqual(
      Schema.toJsonSchemaDocument(operator.claimsSchema),
    );
    expect(service.db).toBe(operator.db);
    expect(viewer.version).toBe(1);
    expect(operator.version).toBe(1);
    const aggregateRelease = makeAggregate({
      definition: accountV1.definition,
      version: 2,
      models: accountV1.models,
      extensions: { receiveCommand: accountV1.extensions.receiveCommand },
      external: accountV1.external,
      actors: { ...accountV1.actors, viewer: aggregate },
    });
    const release = makeService({
      definition: reservationsV1.definition,
      ...reservationProps,
      version: 3,
      contracts: { ...reservationProps.contracts, ...reservationsV1.contracts },
      actors: { operator: service },
    });
    const system = makeSystem({
      name: 'actor-metadata',
      aggregates: { account: { releases: { 2: aggregateRelease } } },
      services: { reservations: { releases: { 3: release } } },
    });
    const spec = makeSystemSpec({ system });
    expect(spec.aggregates.account!.actorVersions.viewer![2]!.version).toBe(2);
    expect(
      spec.services.reservations!.actorVersions.operator![2]!.contracts
        .createReservation,
    ).toBe(1);
    expect(JSON.parse(JSON.stringify(spec))).toEqual(spec);
    expect(spec.services.reservations!.releases[3]!.actors.operator).toBe(2);
    expect(release.actors.operator.contracts.createReservation).toBe(
      service.contracts.createReservation,
    );
    expect(release.contracts.createReservation).toBe(
      service.contracts.createReservation,
    );
  });
  it('retains the same Actor grant when omitting the System grant', () => {
    const release = makeService({
      definition: reservationsV1.definition,
      ...reservationProps,
      version: 2,
      actors: { operator },
    });
    expect(release.contracts).not.toHaveProperty('createReservation');
    expect(release.actors.operator).toBe(operator);
  });
  it('defers credentials projection failure until makeSystemSpec', () => {
    const projectionError = new Error('Credentials projection failed');
    const credentialsSchema = Schema.String.check(
      Schema.makeFilter(() => true, {
        toJsonSchema: () => {
          throw projectionError;
        },
      }),
    );
    const actor = makeActor({
      definition: defineServiceActor({ name: 'metadataFailure' }),
      version: 1,
      db: operator.db,
      exposedModels: operator.exposedModels,
      session: {},
      authentication: {
        identity: makeIdentity({ userId: primitives.text() }),
        credentialsSchema,
        authenticate: () =>
          Effect.succeed({
            identity: { userId: 'reader' },
            claims: { department: 'sales' },
          }),
      },
      contracts: operator.contracts,
      selections: operator.selections,
    });
    const release = makeService({
      definition: reservationsV1.definition,
      version: 2,
      ...reservationProps,

      contracts: { ...reservationProps.contracts, ...reservationsV1.contracts },
      actors: { metadataFailure: actor },
    });
    const system = makeSystem({
      name: 'metadata-failure',
      aggregates: {},
      services: { reservations: { releases: { 2: release } } },
    });
    expect(() => makeSystemSpec({ system })).toThrow(projectionError);
  });
});

const decode = Schema.decodeUnknownSync(SystemSpecSchema, {
  onExcessProperty: 'error',
});
describe('Projected reads', () => {
  it('projects identical fields from newer models', () => {
    const recordFromNewer = makeContract({
      definition: recordDefinition,
      version: 1,
      payload: {},
      models: { reservation: { model: reservationV2, fields: ['expiresAt'] } },
      operations: { record: reservationObservationV1.operations.create },
      program: Effect.fn('recordReservation')(function* ({ db, operations }) {
        const reservation = yield* db.findFirst(reservationV2);
        if (!reservation) return;
        yield* operations.record({
          resourceId: prefixId(reservationObservationV1, reservation.id),
          attributes: {
            reservationId: reservation.id,
            expiresAt: reservation.expiresAt,
          },
        });
      }),
    });
    expect(makeContractSpec(recordFromNewer)).toEqual(
      makeContractSpec(recordReservationV1),
    );
  });
  const projected = { name: 'projected' } as const;
  const release = makeService({
    definition: projected,
    version: 1,
    models: {
      reservation: reservationV2,
      reservationObservation: reservationObservationV1,
    },
    actors: { limited: limitedV1 },
  });
  const olderRelease = upgradeService({
    version: 2,
    rebuildFrom: release,
    contracts: { recordReservation: recordReservationV1 },
    actors: {
      limited: limitedV2,
    },
    models: {
      reservation: reservationV1,
      reservationObservation: reservationObservationV1,
    },
  });
  const system = makeSystem({
    name: 'projected',
    aggregates: {},
    services: { projected: { releases: { 1: release, 2: olderRelease } } },
  });
  const spec = makeSystemSpec({ system });
  it('binds compatible Actor and Service projections', () => {
    expect(decode(spec)).toEqual(spec);
  });
  it('requires matching read field nullability', () => {
    const invalid = structuredClone(spec);
    const model =
      invalid.services.projected!.contractVersions.recordReservation![1]!.models
        .reservation!;
    Reflect.set(model.fields.expiresAt!, 'nullable', true);
    expect(() => decode(invalid)).toThrow(
      'read field reservation.expiresAt is incompatible',
    );
  });
  it('requires a read identity', () => {
    const invalid = structuredClone(spec);
    const model =
      invalid.services.projected!.contractVersions.recordReservation![1]!.models
        .reservation!;
    Reflect.deleteProperty(model.fields, 'id');
    expect(() => decode(invalid)).toThrow(
      'invalid read identity for reservation',
    );
  });
  it('rejects an incompatible native release', () => {
    const incompatible = upgradeModel({
      from: reservationV1,
      version: 3,
      attributes: { expiresAt: primitives.integer({ nullable: true }) },
    });
    const badRelease = makeService({
      definition: projected,
      version: 2,
      contracts: olderRelease.contracts,
      models: {
        reservation: incompatible,
        reservationObservation: reservationObservationV1,
      },
    });
    expect(() =>
      makeSystem({
        name: 'incompatible',
        aggregates: {},
        services: { projected: { releases: { 2: badRelease } } },
      }),
    ).toThrow('reservation.expiresAt');
  });
});
describe('Inverse cardinality', () => {
  const parent = defineModel({
    name: 'projectionParent',
    abbreviation: 'prp',
  });
  const child = defineModel({ name: 'projectionChild', abbreviation: 'prc' });
  const parentV1 = makeModel({
    definition: parent,
    version: 1,
    attributes: { label: primitives.text() },
    indexes: [],
  });
  const reference = {
    model: parent,
    relation: 'parent',
    inverse: 'children',
  } as const;
  const childV1 = makeModel({
    definition: child,
    version: 1,
    attributes: { parentId: modelRef(reference) },
    indexes: [],
  });
  const childV2 = upgradeModel({
    from: childV1,
    version: 2,
    attributes: { parentId: modelRef({ ...reference, unique: true }) },
  });
  const models = { projectionParent: parentV1, projectionChild: childV2 };
  const projectionParent = { model: parentV1, fields: [] } as const;
  const childCount = makeModel({
    definition: defineModel({ name: 'childCount', abbreviation: 'chc' }),
    version: 1,
    attributes: { count: primitives.integer() },
    indexes: [],
  });
  it.effect('authorizes an Aggregate Session exposing the child alone', () =>
    Effect.gen(function* () {
      const exposedModels = { projectionChild: childV2 };
      const db = makeQueryDbVersion({ models: exposedModels });
      const viewer = makeActor({
        definition: defineAggregateActor({ name: 'viewer' }),
        version: 1,
        db,
        exposedModels,
        session: {},
        authentication: accountV1.actors.viewer.authentication,
        contracts: {},
        selections: { projectionChild: db.findMany(childV2) },
      });
      const aggregateRelease = makeAggregate({
        definition: accountV1.definition,
        version: 1,
        models,
        actors: { viewer },
      });
      const aggregateSessionLock = makeAggregateSessionLock({
        identity: viewer.authentication.identity,
        aggregateName: aggregateRelease.name,
        aggregateVersion: aggregateRelease.version,
        actorName: viewer.name,
        actorVersion: viewer.version,
        claimsSchema: viewer.claimsSchema,
        sessionName: 'children',
        contracts: {},
        models: exposedModels,
        modelNames: ['projectionChild'],
      });
      const { sessionSpec } = yield* validateAggregateSessionLock({
        aggregateRelease,
        sessionName: 'children',
        aggregateSessionLock,
      });
      expect(sessionSpec.modelNames).toEqual(['projectionChild']);
    }),
  );
  it('rejects changed native cardinality', () => {
    const readMany = makeContract({
      definition: defineServiceContract('readMany'),
      version: 1,
      payload: {},
      models: {
        projectionParent,
        projectionChild: { model: childV1, fields: ['parentId'] },
      },
      operations: { record: childCount.operations.create },
      program: Effect.fn('readMany')(function* ({ db, operations }) {
        const row = yield* db.findFirst(parentV1, { with: { children: true } });
        if (!row) return;
        yield* operations.record({
          resourceId: prefixId(childCount, row.id),
          attributes: { count: row.children.length },
        });
      }),
    });
    const incompatible = makeService({
      definition: { name: 'relations' },
      version: 1,
      models: { ...models, childCount },
      contracts: { readMany },
    });
    expect(() =>
      makeSystem({
        name: 'relations',
        aggregates: {},
        services: {
          relations: { releases: { 1: incompatible } },
        },
      }),
    ).toThrow('projectionChild.parentId');
  });
  it('rejects changed portable cardinality', () => {
    const readOne = makeContract({
      definition: defineServiceContract('readOne'),
      version: 1,
      payload: {},
      models: {
        projectionParent,
        projectionChild: { model: childV2, fields: ['parentId'] },
      },
      operations: { record: childCount.operations.create },
      program: Effect.fn('readOne')(function* ({ db, operations }) {
        const row = yield* db.findFirst(parentV1, { with: { children: true } });
        if (!row) return;
        yield* operations.record({
          resourceId: prefixId(childCount, row.id),
          attributes: { count: row.children ? 1 : 0 },
        });
      }),
    });
    const release = makeService({
      definition: { name: 'relations' },
      version: 1,
      models: { ...models, childCount },
      contracts: { readOne },
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        name: 'relations',
        aggregates: {},
        services: { relations: { releases: { 1: release } } },
      }),
    });
    expect(decode(spec)).toEqual(spec);
    const field =
      spec.services.relations!.contractVersions.readOne![1]!.models
        .projectionChild!.fields.parentId!;
    Reflect.set(field, 'unique', false);
    expect(() => decode(spec)).toThrow(
      'read field projectionChild.parentId is incompatible',
    );
  });
});

describe('SystemSpec bindings', () => {
  const system = makeSystem({
    name: 'actor-metadata',
    aggregates: { account: { releases: { 1: accountV1 } } },
    services: {
      reservations: { releases: { 1: reservationsV1 } },
      'agent-reservations': {
        releases: { 1: agentReservationsV1 },
        agents: { 'service-expiry': serviceExpiryV1 },
      },
    },
  });
  const spec = makeSystemSpec({ system });
  const owner = spec.services.reservations!;
  const model = owner.modelVersions.reservation![1]!;
  const release = owner.releases[1]!;
  const operator = owner.actorVersions.operator![1]!;
  const contract = owner.contractVersions.createReservation![1]!;
  const expiry =
    spec.services['agent-reservations']!.agentVersions['service-expiry']![1]!;
  it('projects Actor metadata and explicit System and external grants', () => {
    const account = spec.aggregates.account!;
    expect(account.actorVersions.viewer![1]!.authentication).toEqual({
      identity: encodeShape(accountV1.actors.viewer.authentication.identity),
      credentialsJsonSchema: Schema.toJsonSchemaDocument(
        accountV1.actors.viewer.authentication.credentialsSchema,
      ),
      claimsJsonSchema: Schema.toJsonSchemaDocument(
        accountV1.actors.viewer.claimsSchema,
      ),
    });
    expect(operator.authentication).toHaveProperty('credentialsJsonSchema');
    expect(operator.authentication).toHaveProperty('claimsJsonSchema');
    expect(expiry.commandSchedules).toEqual({
      expireServiceReservation: {
        contractVersion: 1,
        modelName: 'agentReservation',
        modelVersion: 1,
        fields: ['expiresAt'],
      },
    });
    expect(operator.contracts.createReservation).toBe(1);
    expect(operator.selections.reservation?.modelName).toBe('reservation');
    expect(account.releases[1]!.trustedContracts.receiveCommand).toBe(1);
    expect(release).toMatchObject({
      external: { recordReservationWork: 1 },
      contracts: { recordReservationObservation: 1 },
      models: { reservation: 1 },
      actors: { operator: 1 },
    });
    expect(contract).toMatchObject({
      commandName: 'createReservation',
      version: 1,
    });
    expect(model).toMatchObject({ modelName: 'reservation', version: 1 });
    expect(contract.operations).toContainEqual({
      operationName: 'create',
      model: { modelName: 'reservation', version: 1 },
    });
    expect(decode(spec)).toEqual(spec);
    expect(spec.hash).toBe(hashSystemSpec(spec));
  });

  const identity = 'identity must match its registry';
  const missing = 'refers to missing';
  it.each([
    ['model name', model, { modelName: 'other' }, identity],
    ['model version', model, { version: 2 }, identity],
    ['contract name', contract, { commandName: 'other' }, identity],
    ['contract version', contract, { version: 2 }, identity],
    ['Actor name', operator, { name: 'other' }, identity],
    ['Actor version', operator, { version: 2 }, identity],
    ['Agent name', expiry, { name: 'other' }, identity],
    ['Agent version', expiry, { agentVersion: 2 }, identity],
    [
      'Agent owner',
      expiry,
      { ownerReleaseVersion: 2 },
      'requires its exact owner release',
    ],
    [
      'Agent contract',
      expiry.commandSchedules.expireServiceReservation!,
      { contractVersion: 2 },
      'must match its owner contract, model and fields',
    ],
    ['release name', release, { name: 'other' }, identity],
    ['release version', release, { version: 2 }, identity],
    ['model', owner, { modelVersions: {} }, missing + ' model reservation@1'],
    [
      'Actor',
      owner,
      { actorVersions: { ...owner.actorVersions, operator: {} } },
      missing + ' Actor operator@1',
    ],
    [
      'model binding',
      release,
      { models: { reservation: 999 } },
      'Actor reservations.auditor model must match its release binding',
    ],
    [
      'private execution inventory',
      release,
      {
        contracts: Object.fromEntries(
          Object.entries(release.contracts).filter(
            ([name]) => name !== 'recordReservationObservation',
          ),
        ),
      },
      'Operation continuation must match its exact source and release inventory',
    ],
    [
      'continuation source',
      owner.contractVersions.recordReservationObservation![1]!.continues!,
      { contractVersion: 2 },
      'Operation continuation must match its exact source and release inventory',
    ],
    [
      'Actor grant binding',
      release,
      { contracts: { ...release.contracts, createReservation: 999 } },
      'Actor grant contract must match its release binding',
    ],
  ] as const)('refuses a mismatched %s', (_name, section, change, error) => {
    // Clone the selected section with the spec so every case mutates only its own copy.
    const copy = structuredClone({ spec, section });
    Object.assign(copy.section, change);
    expect(() => decode(copy.spec)).toThrow(error);
  });
  it('checks contract references even for unbound Actors', () => {
    const invalid = structuredClone(spec);
    const versions = invalid.services.reservations!.actorVersions.operator!;
    const unbound = {
      ...operator,
      version: 99,
      contracts: { createReservation: 1 },
    };
    Reflect.set(versions, 99, unbound);
    expect(decode(invalid)).toEqual(invalid);
    unbound.contracts.createReservation = 999;
    expect(() => decode(invalid)).toThrow('Invalid Actor contract version');
  });
  it.each(['constructor', '__proto__'])(
    'requires an exposed selection for %s',
    modelName => {
      const invalid = structuredClone(spec);
      const actor = invalid.services.reservations!.actorVersions.operator![1]!;
      Reflect.set(actor, 'selections', {
        [modelName]: { ...actor.selections.reservation!, modelName },
      });
      expect(() => decode(invalid)).toThrow(
        'Actor grant requires a selection for every shared model',
      );
    },
  );
  it.each([
    ['constructor', 'has no registered Agent'],
    ['__proto__', 'Expected a lowercase kebab-case name'],
  ])('refuses %s as an unregistered Agent', (name, error) => {
    const serviceAgents = {
      reservations: { [name]: { serviceVersion: 1, agentVersion: 1 } },
    };
    expect(() => decode({ ...spec, serviceAgents })).toThrow(error);
  });
  const obsolete = {
    ...system,
    aggregates: { account: { ...system.aggregates.account, canonical: 1 } },
  };
  it('rejects canonical in the native System', () => {
    // @ts-expect-error Native declarations reject the extra owner field too.
    expect(() => makeSystem(obsolete)).toThrow('canonical');
  });
  it('rejects canonical in configuration', async () => {
    const config = makeConfig({ system });
    try {
      expect(
        Schema.is(ZerospinConfigSchema)({ ...config, system: obsolete }),
      ).toBe(false);
    } finally {
      await config.managedRuntime.dispose();
    }
  });
  it('rejects canonical in portable metadata', () => {
    const invalid = structuredClone(spec);
    Reflect.set(invalid.aggregates.account!, 'canonical', 1);
    expect(() => decode(invalid)).toThrow('canonical');
  });
  const earlier = 'must name a registered earlier release';
  it.each([
    ['missing', {}, 'must name a predecessor'],
    ['unregistered', { rebuildFrom: 2 }, earlier],
    ['self', { branchFrom: 3 }, earlier],
    [
      'ambiguous',
      { rebuildFrom: 1, branchFrom: 1 },
      'can only name one predecessor',
    ],
    [
      'different models',
      { branchFrom: 1, models: {} },
      'must bind the same model names and versions',
    ],
  ] as const)(
    'refuses a Service successor with %s predecessor',
    (_name, changes, error) => {
      const invalid = structuredClone(spec);
      Reflect.set(invalid.services.reservations!.releases, 3, {
        ...release,
        version: 3,
        ...changes,
      });
      expect(() => decode(invalid)).toThrow(error);
    },
  );
});

const receiptOperations = { create: receiptV1.operations.create };

function recordReceipt(
  value: string | number,
  operations: IRecordingOperations<typeof receiptOperations>,
) {
  const recipient = String(value);
  return operations.create({
    resourceId: prefixId(receiptV1, recipient),
    attributes: {
      recipient,
      deliveryState: 'pending',
      providerReference: null,
      failureMessage: null,
      continuationCommandId: null,
    },
  });
}

function receiptHistory() {
  const claims = Schema.Struct({ userId: Schema.String });
  const v1 = makeContract({
    definition: defineServiceContract('recordReceipt'),
    version: 1,
    payload: { value: primitives.integer() },
    operations: receiptOperations,
    program: ({ operations, payload }) =>
      recordReceipt(payload.value, operations),
  });
  const v2 = upgradeContract({
    from: v1,
    version: 2,
    payload: { value: primitives.text() },
    up: ({ payload }) => Effect.succeed({ value: String(payload.value) }),
    program: ({ operations, payload }) =>
      recordReceipt(payload.value, operations),
  });
  const models = { receipt: receiptV1 };
  const db = makeQueryDbVersion({ models });
  const actor = makeActor({
    definition: defineServiceActor({ name: 'reader' }),
    version: 1,
    db,
    exposedModels: models,
    session: {},
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.Literal('reader'),
      claimsSchema: claims,
      authenticate: () =>
        Effect.succeed({
          identity: { userId: 'reader' },
          claims: { userId: 'reader' },
        }),
    },
    selections: { receipt: db.findMany(receiptV1) },
    contracts: { recordReceipt: v2 },
  });
  const oldRelease = makeService({
    definition: { name: 'receipt-history' },
    version: 2,
    models,
    actors: { reader: actor },
  });
  return { v2, actor, oldRelease };
}
describe('Actor contract history', () => {
  it('rejects ordinary Actor contracts in Agent schedules', () => {
    const { v2 } = receiptHistory();
    expect(() =>
      makeServiceAgentRelease({
        serviceName: 'receipt-history',
        serviceVersion: 2,
        agentName: 'invalid',
        agentVersion: 1,
        // @ts-expect-error Only Agent contracts can be scheduled.
        commandSchedules: {
          recordReceipt: {
            contract: v2,
            model: receiptV1,
            fields: [],
            dueAt: () => null,
          },
        },
      }),
    ).toThrow(/recordReceipt.*contract/s);
  });
  it('captures every replay codec while keeping exact release bindings', () => {
    const { v2, actor, oldRelease } = receiptHistory();
    const v3 = upgradeContract({ from: v2, version: 3 });
    const release = makeService({
      definition: { name: 'receipt-history' },
      version: 3,
      models: oldRelease.models,
      actors: {
        reader: upgradeActor({
          from: actor,
          version: 2,
          db: actor.db,
          contracts: { recordReceipt: v3 },
        }),
      },
    });
    const system = makeSystem({
      name: 'history',
      aggregates: {},
      services: { 'receipt-history': { releases: { 3: release } } },
    });
    const spec = makeSystemSpec({ system });
    const owner = spec.services['receipt-history']!;
    const versions = owner.contractVersions.recordReceipt!;
    const historical = versions[1]!;
    const selected = versions[3]!;
    expect(Object.keys(versions)).toEqual(['1', '2', '3']);
    expect(owner.releases[3]?.contracts.recordReceipt).toBe(3);
    expect(historical.payloadShape).not.toEqual(selected.payloadShape);
    expect(historical).not.toHaveProperty('claimsJsonSchema');
    expect(selected).not.toHaveProperty('payloadShapes');
    expect(selected).not.toHaveProperty('failureSchemas');
    expect(selected).not.toHaveProperty('previous');
    expect(Object.isFrozen(historical.payloadShape)).toBe(false);
    expect(oldRelease.actors.reader).toBe(actor);
    expect(actor.contracts.recordReceipt).toBe(v2);
    expect(() => upgradeContract({ from: v3, version: 4 })).toThrow(
      'belongs to a finalized System',
    );
    expect(makeSystemSpec({ system }).hash).toBe(spec.hash);

    const older = makeSystemSpec({
      system: makeSystem({
        name: 'history',
        aggregates: {},
        services: {
          'receipt-history': { releases: { 2: oldRelease } },
        },
      }),
    });
    const olderOwner = older.services['receipt-history']!;
    expect(Object.keys(olderOwner.contractVersions.recordReceipt!)).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(olderOwner?.releases[2]?.contracts.recordReceipt).toBe(2);
    expect(
      olderOwner?.actorVersions.reader?.[actor.version]?.contracts
        .recordReceipt,
    ).toBe(2);
    expect(actor.contracts.recordReceipt).toBe(v2);
  });
});
describe('SystemSpec serialization', () => {
  it('retains an own __proto__ contract name through compilation and decoding', () => {
    const contract = makeContract({
      definition: defineServiceContract('__proto__'),
      version: 1,
      payload: { value: primitives.text() },
      operations: receiptOperations,
      program: ({ operations, payload }) =>
        recordReceipt(payload.value, operations),
    });
    const release = makeService({
      definition: { name: 'prototype-names' },
      version: 1,
      models: { receipt: receiptV1 },
      contracts: { ['__proto__']: contract },
    });
    const system = makeSystem({
      name: 'prototype-names',
      aggregates: {},
      services: { 'prototype-names': { releases: { 1: release } } },
    });
    const spec = makeSystemSpec({ system });
    const owner = spec.services['prototype-names']!;
    expect(Object.hasOwn(owner.contractVersions, '__proto__')).toBe(true);
    expect(owner.contractVersions['__proto__']?.[1]?.commandName).toBe(
      '__proto__',
    );
    expect(Object.hasOwn(owner.releases[1]?.contracts ?? {}, '__proto__')).toBe(
      true,
    );
    expect(owner.releases[1]?.trustedContracts['__proto__']).toBe(1);
    const decoded = decode(JSON.parse(JSON.stringify(spec)));
    expect(decoded).toEqual(spec);
    expect(hashSystemSpec(decoded)).toBe(spec.hash);
  });
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'receipt-metadata',
      aggregates: {},
      services: {
        receipts: { releases: { 1: receipts } },
      },
    }),
  });
  const owner = spec.services.receipts!;
  const external = owner.contractVersions.sendExternalReceipt![1]!;
  it('retains external schema facts across serialization', () => {
    expect(external.external).toEqual({
      responseJsonSchema: Schema.toJsonSchemaDocument(
        sendExternalReceiptV1.external.response,
      ),
      continuation: { commandName: 'recordReceiptDelivery', version: 1 },
    });
    expect(external).not.toHaveProperty('claimsJsonSchema');
    expect(decode(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
    expect(Object.isFrozen(spec)).toBe(false);
    expect(Object.isFrozen(owner.contractVersions)).toBe(false);
  });
  it('ignores object order and the hash itself', () => {
    const reordered = JSON.parse(
      JSON.stringify(spec, (_key, value: unknown) =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).reverse())
          : value,
      ),
    );
    expect(hashSystemSpec(reordered)).toBe(spec.hash);
    expect(hashSystemSpec({ ...spec, systemName: 'changed' })).not.toBe(
      spec.hash,
    );
    expect(hashSystemSpec({ ...spec, hash: 'ignored' })).toBe(spec.hash);
  });
  it('preserves array order', () => {
    const ordered = structuredClone(spec);
    const result = { enum: ['one', 'two'] };
    Reflect.set(
      ordered.services.receipts!.contractVersions.sendExternalReceipt![1]!,
      'resultJsonSchema',
      result,
    );
    const hash = hashSystemSpec(decode(ordered));
    result.enum.reverse();
    expect(hashSystemSpec(decode(ordered))).not.toBe(hash);
  });
  it('rejects non-JSON result schemas', () => {
    expect(() =>
      Schema.decodeUnknownSync(ContractSpecSchema)({
        ...external,
        resultJsonSchema: () => undefined,
      }),
    ).toThrow('resultJsonSchema');
  });
  it('rejects unexpected metadata without mutation', () => {
    const invalid = { ...spec, queries: {} };
    const before = structuredClone(invalid);
    expect(() => decode(invalid)).toThrow('queries');
    expect(invalid).toEqual(before);
  });
  it('rejects the wrong registry key without finalizing the graph', () => {
    const { v2, oldRelease } = receiptHistory();
    const unfinalized = {
      name: 'history',
      aggregates: {},
      services: { 'receipt-history': { releases: { 2: oldRelease } } },
    };
    expect(() => makeSystemSpec({ system: unfinalized })).toThrow(
      'requires contract lineage finalized by makeSystem',
    );
    expect(() =>
      makeSystem({
        name: 'history',
        aggregates: {},
        // @ts-expect-error The runtime also rejects the wrong owner registry key.
        services: { different: { releases: { 2: oldRelease } } },
      }),
    ).toThrow('Service key different does not match receipt-history');
    expect(() => upgradeContract({ from: v2, version: 3 })).not.toThrow();
  });
});

const unexpected = () => Effect.die('Unexpected administrative RPC');
type IRpc = IApi<ISystemApiRpc>;
const rpc: IRpc = {
  healthcheck: unexpected,
  initialize: unexpected,
  executeServiceQuery: unexpected,
  executeAggregateQuery: unexpected,
  executeSystemAggregateCommand: unexpected,
  executeServiceCommand: unexpected,
  getRepoRegistrations: unexpected,
  getRepoTableRows: unexpected,
  preflightDeployment: unexpected,
  acceptSystemSpec: unexpected,
  getExecutingWorkerVersion: unexpected,
  makeSystemSpec: unexpected,
};
const recordedAt = new Date('2026-10-17T12:00:00Z');
const success = Effect.succeed({
  _tag: 'Success' as const,
  success: null,
  finalizedAt: recordedAt,
});
describe('SDK command preparation', () => {
  const receipt = {
    receiptId: 'rcp_prepared' as const,
    recipient: 'original@example.com',
  };
  const service = { contractName: 'requestReceipt', payload: receipt } as const;
  const aggregate = {
    aggregateId: 'acc_one',
    contractName: 'changeAggregateReservation',
    payload: { reservationId: 'arv_one', expiresAt: 120, action: 'create' },
  } as const;
  it.effect('retains prepared Service payloads on retry and re-execution', () =>
    Effect.gen(function* () {
      const failure = yield* encodeError(
        makeZerospinError('rpc-invocation-failed'),
      );
      const submit = vi
        .fn<IRpc['executeServiceCommand']>()
        .mockReturnValueOnce(Effect.fail(failure))
        .mockReturnValue(success);
      const api = makeSystemApi({
        rpc: { ...rpc, executeServiceCommand: submit },
      });
      const input = { ...service, payload: { ...receipt } };
      const operation = api.executeServiceCommand(receipts, input);
      input.payload.recipient = 'changed@example.com';
      expect(
        (yield* operation.pipe(Effect.retry({ times: 1 }))).finalizedAt,
      ).toBe(recordedAt);
      expect(submit).toHaveBeenCalledTimes(2);
      yield* operation;
      const request = {
        command: {
          serviceName: 'receipts',
          serviceVersion: 1,
          kind: 'system',
          origin: 'system',
          commandName: 'requestReceipt',
          contractVersion: 1,
          payload: JSON.stringify(receipt),
        },
      };
      expect(submit.mock.calls).toEqual([[request], [request], [request]]);
    }),
  );
  it.effect('binds the addressed Aggregate release and instance', () =>
    Effect.gen(function* () {
      const submit = vi.fn(() => success);
      const api = makeSystemApi({
        rpc: { ...rpc, executeSystemAggregateCommand: submit },
      });
      yield* api.executeSystemAggregateCommand(agentAccountV1, aggregate);
      expect(submit).toHaveBeenCalledExactlyOnceWith({
        command: {
          aggregateName: 'agent-account',
          aggregateVersion: 1,
          aggregateId: 'acc_one',
          kind: 'system',
          origin: 'system',
          commandName: 'changeAggregateReservation',
          contractVersion: 1,
          payload: JSON.stringify(aggregate.payload),
        },
      });
    }),
  );
  const unavailable = 'administrative-contract-unavailable';
  const invalid = 'system-command-input-invalid';
  const denied = [
    {
      name: 'prototype key',
      change: { contractName: 'toString' },
      code: unavailable,
    },
    {
      name: 'external grant',
      change: {},
      grant: { external: {} },
      code: unavailable,
    },
    {
      name: 'Agent-only grant',
      change: {},
      grant: { agentResource: { name: 'reservation', abbreviation: 'res' } },
      code: unavailable,
    },
    { name: 'forged ID', change: { id: 'cmd_forged' }, code: invalid },
    {
      name: 'invalid payload',
      change: { payload: {} },
      code: 'validate-command-payload-failed',
    },
  ];
  it.effect.each([
    ...denied,
    {
      name: 'ungranted contract',
      change: { contractName: 'sendExternalReceipt' },
      code: unavailable,
    },
  ])('refuses Service $name before dispatch', row =>
    Effect.gen(function* () {
      const submit = vi.fn(unexpected);
      const api = makeSystemApi({
        rpc: { ...rpc, executeServiceCommand: submit },
      });
      const input = Object.assign({ ...service }, row.change);
      const requestReceipt = Object.assign(
        { ...receipts.contracts.requestReceipt },
        'grant' in row ? row.grant : {},
      );
      const release = Object.assign(
        { ...receipts },
        {
          contracts: { ...receipts.contracts, requestReceipt },
        },
      );
      expect(
        yield* Effect.flip(api.executeServiceCommand(release, input)),
      ).toMatchObject({ code: row.code });
      expect(submit).not.toHaveBeenCalled();
    }),
  );
  it.effect.each([
    ...denied,
    { name: 'empty ID', change: { aggregateId: '' }, code: invalid },
    {
      name: 'Agent-only contract',
      change: { contractName: 'expireScheduledReservation' },
      code: unavailable,
    },
  ])('refuses Aggregate $name before dispatch', row =>
    Effect.gen(function* () {
      const submit = vi.fn(unexpected);
      const api = makeSystemApi({
        rpc: { ...rpc, executeSystemAggregateCommand: submit },
      });
      const input = Object.assign({ ...aggregate }, row.change);
      const changeAggregateReservation = Object.assign(
        {
          ...agentAccountV1.contracts.changeAggregateReservation,
        },
        'grant' in row ? row.grant : {},
      );
      const release = Object.assign(
        { ...agentAccountV1 },
        {
          contracts: {
            ...agentAccountV1.contracts,
            changeAggregateReservation,
          },
        },
      );
      expect(
        yield* Effect.flip(api.executeSystemAggregateCommand(release, input)),
      ).toMatchObject({ code: row.code });
      expect(submit).not.toHaveBeenCalled();
    }),
  );
});

describe('SDK query responses', () => {
  const queries = makeQueryDbVersion({
    models: receipts.models,
  });
  const columns = { createdAt: true, id: true, recipient: true } as const;
  const selection = queries.findMany(receiptV1, { columns });
  const read = prepareReadQuery(selection);
  const response = {
    compilerVersion: read.compilerVersion,
    layout: read.layout,
    rows: [[recordedAt.getTime(), 'rcp_read', 'reader@example.com']],
  };
  const service = {
    serviceName: 'receipts',
    serviceVersion: 1,
    query: selection,
  };
  const aggregate = {
    aggregateName: 'receiptArchive',
    aggregateVersion: 1,
    aggregateId: 'archive_one',
    query: selection,
  };
  const rows = [
    { id: 'rcp_read', recipient: 'reader@example.com', createdAt: recordedAt },
  ];
  it.effect('maps positional Service rows', () =>
    Effect.gen(function* () {
      const api = makeSystemApi({
        rpc: { ...rpc, executeServiceQuery: () => Effect.succeed(response) },
      });
      expect(yield* api.executeServiceQuery(service)).toEqual(rows);
    }),
  );
  it.effect('maps positional Aggregate rows', () =>
    Effect.gen(function* () {
      const api = makeSystemApi({
        rpc: { ...rpc, executeAggregateQuery: () => Effect.succeed(response) },
      });
      expect(yield* api.executeAggregateQuery(aggregate)).toEqual(rows);
    }),
  );
  it.effect('distinguishes empty first and many results', () =>
    Effect.gen(function* () {
      const api = makeSystemApi({
        rpc: {
          ...rpc,
          executeServiceQuery: () => Effect.succeed({ ...response, rows: [] }),
        },
      });
      expect(
        yield* api.executeServiceQuery({
          ...service,
          query: queries.findFirst(receiptV1, { columns }),
        }),
      ).toBeUndefined();
      expect(yield* api.executeServiceQuery(service)).toEqual([]);
    }),
  );
  const serviceMismatch = 'service-query-result-mismatch';
  const aggregateMismatch = 'aggregate-query-result-mismatch';
  const malformed = 'rpc-invalid-response';
  for (const [change, serviceCode, aggregateCode] of [
    [{ compilerVersion: 'different' }, serviceMismatch, aggregateMismatch],
    [{ layout: [] }, serviceMismatch, aggregateMismatch],
    [{ extra: true }, malformed, malformed],
  ] as const) {
    const reply = () => Effect.succeed({ ...response, ...change });
    const field = Object.keys(change)[0];
    it.effect(`refuses Service wire ${field}`, () =>
      Effect.gen(function* () {
        const api = makeSystemApi({
          rpc: { ...rpc, executeServiceQuery: reply },
        });
        expect(
          yield* Effect.flip(api.executeServiceQuery(service)),
        ).toMatchObject({ code: serviceCode });
      }),
    );
    it.effect(`refuses Aggregate wire ${field}`, () =>
      Effect.gen(function* () {
        const api = makeSystemApi({
          rpc: { ...rpc, executeAggregateQuery: reply },
        });
        expect(
          yield* Effect.flip(api.executeAggregateQuery(aggregate)),
        ).toMatchObject({ code: aggregateCode });
      }),
    );
  }
  it('rejects obsolete query input', () => {
    expect(() =>
      Schema.decodeUnknownSync(ServiceQuerySchema)(
        {
          serviceName: 'receipts',
          serviceVersion: 1,
          queryName: 'legacy',
          params: {},
        },
        { onExcessProperty: 'error' },
      ),
    ).toThrow(/queryName|modelName/);
  });
});

const seedSubmit = vi.hoisted(() => vi.fn<IRpc['executeServiceCommand']>());
vi.mock('@zerospin/cli/dist/deploy/loadConfigFn.js', () => ({
  loadConfigFn: () =>
    Effect.succeed({
      zerospinSystemUrl: 'https://seeds.example',
      zerospinSecretKey: 'seed-secret',
    }),
}));
vi.mock('@zerospin/core/utils/getApi/getApi', () => ({
  getApi: () => () =>
    Effect.succeed({ ...rpc, executeServiceCommand: seedSubmit }),
}));
vi.mock('@zerospin/cli/dist/ProcedureStep/useProgram.js', () => ({
  useProgram: () => ({ status: 'success', data: undefined, error: undefined }),
}));
describe('Shopping seed program', () => {
  beforeEach(() => {
    seedSubmit.mockReset().mockReturnValue(success);
  });
  const cwd = fileURLToPath(
    new URL('../../../../examples/shopping/', import.meta.url),
  );
  const fileSystem = FileSystem.makeNoop({
    exists: filePath => Effect.sync(() => existsSync(filePath)),
    readFileString: filePath =>
      Effect.sync(() => readFileSync(filePath, 'utf8')),
  });
  const filePath = './src/zerospin/seeds.ts';
  const run = seedFn({ cwd, filePath }).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provide(Path.layer),
  );
  it.effect('submits the same ordered commands on rerun', () =>
    Effect.gen(function* () {
      expect(yield* run).toBeUndefined();
      const original = [...seedSubmit.mock.calls];
      expect(original).toHaveLength(12);
      expect(original.every(([{ command }]) => !('id' in command))).toBe(true);
      seedSubmit.mockClear();
      yield* run;
      expect(seedSubmit.mock.calls).toEqual(original);
    }),
  );
  it.effect('stops at the first business refusal', () =>
    Effect.gen(function* () {
      const failure = yield* encodeError(
        makeZerospinError('product-price-invalid'),
      );
      seedSubmit
        .mockReturnValueOnce(success)
        .mockReturnValueOnce(success)
        .mockReturnValueOnce(
          Effect.succeed({
            _tag: 'Failure' as const,
            failure,
            finalizedAt: recordedAt,
          }),
        );
      expect(yield* Effect.flip(run)).toMatchObject({
        code: 'seed-submit-failed',
      });
      expect(seedSubmit).toHaveBeenCalledTimes(3);
    }),
  );
  it.effect('stops at a transport defect', () =>
    Effect.gen(function* () {
      seedSubmit.mockReturnValueOnce(
        Effect.die(new Error('Seed transport failed')),
      );
      expect(yield* Effect.flip(run)).toMatchObject({
        code: 'seed-submit-failed',
      });
      expect(seedSubmit).toHaveBeenCalledTimes(1);
    }),
  );
  it.effect('submits nothing on import failure', () =>
    Effect.gen(function* () {
      const failure = yield* seedFn({
        cwd,
        filePath: '../../packages/cli/README.md',
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provide(Path.layer),
        Effect.flip,
      );
      expect(failure).toMatchObject({ code: 'seed-load-failed' });
      expect(seedSubmit).not.toHaveBeenCalled();
    }),
  );
  it('reports void completion', () => {
    const completed = renderToStaticMarkup(
      createElement(Seed, { args: [filePath] }),
    );
    expect(completed).toContain('Seed program completed');
    expect(completed).not.toContain('commands submitted');
  });
});
