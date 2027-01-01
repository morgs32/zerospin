import { expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import type { IServiceResourceRequest } from '@zerospin/core/serviceSession/ServiceResourceChangesSchema';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { System } from '@zerospin/core/system/System';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { readResourceChanges } from '../../src/ServiceActorVersionRepo/readResourceChanges.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { applyEvaluatedCommandsTx } from '../../src/serviceProjection/applyEvaluatedCommandsTx.ts';
import * as serviceSelection from '../../src/serviceProjection/readServiceResources.ts';
import { serviceProjectionDbConfig } from '../../src/serviceProjection/serviceProjectionDbConfig.ts';
import { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { organizationV1 } from '../declarations/models/organizationV1.ts';

const models = {
  agentReservation: agentReservationV1,
  organization: organizationV1,
};
const queries = makeQueryDbVersion({ models });
const contracts = { changeServiceReservation: changeServiceReservationV1 };
const viewer = makeActor({
  definition: defineServiceActor({ name: 'viewer' }),
  version: 1,
  db: queries,
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Literal('member'),
    claimsSchema: Schema.Struct({}),
    authenticate: () =>
      Effect.succeed({ identity: { userId: 'one' }, claims: {} }),
  },
  exposedModels: models,
  selections: {
    agentReservation: queries.findMany(agentReservationV1),
    organization: queries.findMany(organizationV1),
  },
  authorize: () => Effect.void,
  contracts,
  scheduledContracts: contracts,
  onEvaluatedCommand: ({ command, scheduleCommand }) =>
    scheduleCommand(changeServiceReservationV1, {
      key: command.id,
      at: 60_000,
      payload: {
        action: 'delete',
        reservationId: 'arv_transient',
        expiresAt: 0,
      },
    }).pipe(Effect.asVoid),
});
const service = makeService({
  definition: { name: 'agent-reservations' },
  version: 1,
  models,
  actors: { viewer },
  contracts,
});
const address = { serviceName: 'agent-reservations', serviceVersion: 1 };
const key = {
  systemId: 'service-selection-batch',
  ...address,
  actorName: 'viewer',
  actorVersion: 1,
  identity: { userId: 'one' },
};
const system = makeSystem({
  name: key.systemId,
  aggregates: {},
  services: {
    [address.serviceName]: { releases: { 1: service }, scheduleDispatcher: 1 },
  },
});
const claims = { identity: key.identity, claims: {} };
const serviceSessionLock = makeServiceSessionLock({
  ...address,
  kind: 'service',
  actorName: key.actorName,
  actorVersion: key.actorVersion,
  sessionName: 'viewer',
  identity: viewer.authentication.identity,
  claimsSchema: viewer.claimsSchema,
  models,
  modelNames: Object.keys(models),
  contracts,
});

vi.mock('cloudflare:workers', () => ({ env: {} }));

it.effect(
  'commits both Service Actor hooks while publishing the final selection once',
  () =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(
        makeResourceDbConfig({
          models,
          otherTables: serviceProjectionDbConfig.tables,
        }),
      );
      const outcome = {
        _tag: 'Success',
        success: null,
        finalizedAt: new Date(1_000),
      } as const;
      const genesis = genesisDispositionChainHash();
      const { actorEnrollment, materializationHead } =
        serviceProjectionDbConfig.schema;
      db.insert(actorEnrollment)
        .values({
          singletonId: 1,
          caughtUpThrough: 0,
          dispositionChainHash: genesis,
          ready: true,
        })
        .run();
      db.insert(materializationHead)
        .values({
          singletonId: 1,
          serviceIndex: 0,
          dispositionChainHash: genesis,
        })
        .run();
      const read = (request: IServiceResourceRequest) =>
        readResourceChanges({
          db,
          key,
          signingKey: new Uint8Array(32),
          input: { request, claims, serviceSessionLock },
        }).pipe(Effect.provideService(System, system));
      const initial = yield* read({ afterIndex: null });
      if (!initial.checkpoint)
        return expect.fail('Expected a complete empty Service view');
      const firstHash = advanceDispositionChainHash({
        previousDispositionChainHash: genesis,
        serviceIndex: 1,
        commandId: 'cmd_add',
        outcome,
      });
      const finalHash = advanceDispositionChainHash({
        previousDispositionChainHash: firstHash,
        serviceIndex: 2,
        commandId: 'cmd_remove',
        outcome,
      });
      const source = {
        ...address,
        actorName: key.actorName,
        actorVersion: key.actorVersion,
        origin: 'session',
        claims,
        actorAccess: { _tag: 'Authorized', access: {} },
        nodeId: 'nod_origin',
        sessionName: 'viewer',
        sessionId: 'sesn_origin',
        commandName: 'changeServiceReservation',
        contractVersion: 1,
        outcome,
      } as const;
      const resource = {
        modelName: 'agentReservation',
        modelVersion: 1,
        operationIndex: 0,
        resourceId: 'arv_transient',
      } as const;
      const rows = [
        {
          ...source,
          id: 'cmd_add',
          pushIndex: 1,
          sessionIndex: 1,
          serviceIndex: 1,
          dispositionChainHash: firstHash,
          payload:
            '{"action":"create","reservationId":"arv_transient","expiresAt":2000}',
          operations: [
            {
              ...resource,
              operationName: 'create',
              body: '{"attributes":{"expiresAt":2000}}',
            },
          ],
        },
        {
          ...source,
          id: 'cmd_remove',
          pushIndex: 2,
          sessionIndex: 2,
          serviceIndex: 2,
          dispositionChainHash: finalHash,
          payload:
            '{"action":"delete","reservationId":"arv_transient","expiresAt":0}',
          operations: [{ ...resource, operationName: 'delete', body: '{}' }],
        },
      ] satisfies IEvaluatedServiceCommand[];

      const selections = vi.spyOn(serviceSelection, 'readServiceResources');
      yield* applyEvaluatedCommandsTx(db, {
        key,
        serviceRelease: service,
        rows,
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            const count = selections.mock.calls.length;
            selections.mockRestore();
            expect(count).toBe(2);
          }),
        ),
      );
      const schedules = commandScheduleDbConfig.schema.commandSchedules;
      expect(
        db.select().from(schedules).orderBy(schedules.sourceIndex).all(),
      ).toMatchObject([
        { key: 'cmd_add', sourceIndex: 1 },
        { key: 'cmd_remove', sourceIndex: 2 },
      ]);
      expect(
        yield* read({
          afterIndex: 0,
          dispositionChainHash: genesis,
          view: initial.view,
        }),
      ).toMatchObject({
        cursor: null,
        rows: [],
        checkpoint: { serviceIndex: 2, dispositionChainHash: finalHash },
      });
      const inventedIntermediate =
        serviceCheckpointView(initial.view.slice(0, 64), {
          serviceIndex: 1,
          dispositionChainHash: firstHash,
        }) + initial.view.slice(128);
      expect(
        yield* Effect.result(
          read({
            afterIndex: 1,
            dispositionChainHash: firstHash,
            view: inventedIntermediate,
          }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'projection-resource-view-mismatch' },
      });
      expect(yield* read({ afterIndex: null })).toMatchObject({
        cursor: null,
        rows: [],
        checkpoint: { serviceIndex: 2, dispositionChainHash: finalHash },
      });
    }),
);

it.effect(
  'pages past an indivisible Service resource over the usual byte budget',
  () =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(
        makeResourceDbConfig({
          models,
          otherTables: serviceProjectionDbConfig.tables,
        }),
      );
      const genesis = genesisDispositionChainHash();
      db.insert(serviceProjectionDbConfig.schema.actorEnrollment)
        .values({
          singletonId: 1,
          caughtUpThrough: 0,
          dispositionChainHash: genesis,
          ready: true,
        })
        .run();
      const outcome = {
        _tag: 'Success',
        success: null,
        finalizedAt: new Date(1000),
      } as const;
      const dispositionChainHash = advanceDispositionChainHash({
        previousDispositionChainHash: genesis,
        serviceIndex: 1,
        commandId: 'cmd_large',
        outcome,
      });
      const admin = 'a'.repeat(1_048_576);
      yield* applyEvaluatedCommandsTx(db, {
        key,
        serviceRelease: service,
        rows: [
          {
            ...address,
            origin: 'direct',
            id: 'cmd_large',
            serviceIndex: 1,
            commandName: 'createOrganization',
            contractVersion: 1,
            payload: '{}',
            dispositionChainHash,
            outcome,
            operations: [
              {
                operationName: 'create',
                operationIndex: 0,
                modelName: 'organization',
                modelVersion: 1,
                resourceId: 'org_large',
                body: JSON.stringify({ attributes: { admin, accepts: true } }),
              },
            ],
          },
        ],
      });
      const read = (request: IServiceResourceRequest) =>
        readResourceChanges({
          db,
          key,
          signingKey: new Uint8Array(32),
          input: { request, claims, serviceSessionLock },
        }).pipe(Effect.provideService(System, system));
      const first = yield* read({ afterIndex: null });
      expect(first.checkpoint).toBeNull();
      expect(first.rows).toHaveLength(1);
      expect(first.rows[0]).toMatchObject({
        resourceId: 'org_large',
        deleted: false,
      });
      expect(JSON.parse(first.rows[0]!.resource!).admin).toBe(admin);
      if (!first.cursor)
        return expect.fail('Expected the large row to have a continuation');
      expect(yield* read({ cursor: first.cursor })).toMatchObject({
        rows: [],
        cursor: null,
        checkpoint: { serviceIndex: 1, dispositionChainHash },
      });
    }),
);
