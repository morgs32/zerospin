import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { System } from '@zerospin/core/system/System';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { validateAggregateSessionLock } from '../../src/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.ts';
import { validateServiceSessionLock } from '../../src/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.ts';

const identity = makeIdentity({ userId: primitives.text() });
const authentication = {
  identity,
  credentialsSchema: Schema.String,
  authenticate: () => Effect.die('unused'),
};

const messageModel = defineModel({ name: 'message', abbreviation: 'msg' });
const message = makeModel({
  definition: messageModel,
  version: 1,
  indexes: [],
  attributes: { body: primitives.text() },
});
const report = makeModel({
  definition: defineModel({ name: 'report', abbreviation: 'rpt' }),
  version: 1,
  indexes: [],
  attributes: {
    reporter: primitives.text(),
    messageId: modelRef({
      model: messageModel,
      nullable: false,
      relation: 'message',
      inverse: 'reports',
    }),
  },
});
const db = makeQueryDbVersion({ models: { message, report } });
const selections = {
  message: db.findMany(message, {
    where: { reports: { reporter: { eq: sql.placeholder('userId') } } },
  }),
  report: db.findMany(report),
};
const exposedModels = { message };
const shared = {
  version: 3,
  authentication,
  db,
  selections,
  exposedModels,
  session: {},
};
const send = {
  version: 2,
  payload: {
    sender: identity.userId,
    messageId: primitives.id({ abbreviation: 'msg' }),
    body: primitives.text(),
  },
  models: { message: { model: message, fields: ['body'] } },
  operations: { send: message.operations.create },
} as const;
const abuse = {
  version: 1,
  payload: {
    reporter: primitives.text(),
    messageId: primitives.id({ abbreviation: 'msg' }),
    reportId: primitives.id({ abbreviation: 'rpt' }),
  },
  operations: { create: report.operations.create },
} as const;
const session = {
  systemName: 'chat',
  sessionName: 'inbox',
  actorName: 'member',
  actorVersion: 3,
  identity,
  models: exposedModels,
} as const;
const binding = {
  sendMessage: { contractVersion: 2, identityBindings: { sender: 'userId' } },
};
const privateGrant = {
  contracts: { reportAbuse: { commandName: 'reportAbuse', version: 1 } },
  identityBindings: {},
};
const missingModel = {
  reason: 'operation-model-missing',
  definitionPath: 'contracts.reportAbuse.models',
};

describe('Aggregate Session eligibility', () => {
  const sendMessage = makeContract({
    definition: defineAggregateContract('sendMessage'),
    ...send,
    program: ({ operations, payload }) =>
      operations.send({
        resourceId: payload.messageId,
        attributes: { body: payload.body },
      }),
  });
  const reportAbuse = makeContract({
    definition: defineAggregateContract('reportAbuse'),
    ...abuse,
    program: ({ operations, payload }) =>
      operations.create({
        resourceId: payload.reportId,
        attributes: {
          reporter: payload.reporter,
          messageId: payload.messageId,
        },
      }),
  });
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    ...shared,
    contracts: { sendMessage, reportAbuse },
  });
  const team = makeAggregate({
    definition: { name: 'team' },
    version: 1,
    models: db.models,
    actors: { member },
  });
  const system = makeSystem({
    name: 'chat',
    aggregates: { team: { releases: { 1: team } } },
  });
  const definition = makeAggregateSessionDefinition<typeof system>()({
    ...session,
    aggregateName: 'team',
    aggregateVersion: 1,
    contracts: { sendMessage },
  });
  const lock = makeAggregateSessionLock(definition);
  const input = { aggregateRelease: team, sessionName: session.sessionName };
  it.effect(
    'selects messages through a private relation without syncing reports',
    () =>
      Effect.gen(function* () {
        const spec = Schema.decodeUnknownSync(ReleaseSpecSchema)(
          JSON.parse(JSON.stringify(makeReleaseSpec(team))),
        );
        expect(spec.actors.member?.contracts).toEqual({
          sendMessage: 2,
          reportAbuse: 1,
        });
        expect(lock.identityBindings).toEqual(binding);
        expect(Object.keys(lock.models)).toEqual(['message']);
        yield* validateAggregateSessionLock({
          ...input,
          aggregateSessionLock: lock,
        });
      }),
  );
  it.effect.each([
    { name: 'different owner version', change: { aggregateVersion: 2 } },
    { name: 'missing sender binding', change: { identityBindings: {} } },
    {
      name: 'wrong contract version',
      change: {
        contracts: {
          sendMessage: { ...lock.contracts.sendMessage!, version: 1 },
        },
      },
    },
    { name: 'private mutation', change: privateGrant, extra: missingModel },
  ])('refuses $name', row =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(
        validateAggregateSessionLock({
          ...input,
          aggregateSessionLock: { ...lock, ...row.change },
        }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: {
          code: 'aggregate-session-lock-unsupported',
          ...('extra' in row ? { extra: row.extra } : {}),
        },
      });
    }),
  );
});

describe('Service Session eligibility', () => {
  const sendMessage = makeContract({
    definition: defineServiceContract('sendMessage'),
    ...send,
    program: ({ operations, payload }) =>
      operations.send({
        resourceId: payload.messageId,
        attributes: { body: payload.body },
      }),
  });
  const reportAbuse = makeContract({
    definition: defineServiceContract('reportAbuse'),
    ...abuse,
    program: ({ operations, payload }) =>
      operations.create({
        resourceId: payload.reportId,
        attributes: {
          reporter: payload.reporter,
          messageId: payload.messageId,
        },
      }),
  });
  const member = makeActor({
    definition: defineServiceActor({ name: 'member' }),
    ...shared,
    contracts: { sendMessage, reportAbuse },
  });
  const inbox = makeActor({
    definition: defineServiceActor({ name: 'inbox' }),
    version: 3,
    authentication,
    db,
    selections,
    contracts: { sendMessage },
  });
  const mail = makeService({
    definition: { name: 'mail' },
    version: 1,
    models: db.models,
    actors: { member, inbox },
  });
  const system = makeSystem({
    name: 'chat',
    aggregates: {},
    services: { mail: { releases: { 1: mail } } },
  });
  const input = {
    serviceName: 'mail',
    serviceVersion: 1,
    sessionName: session.sessionName,
  };
  const lock = makeServiceSessionLock(
    makeServiceSessionDefinition({
      ...session,
      ...input,
      contracts: { sendMessage },
    }),
  );
  const readOnly = makeServiceSessionLock(
    makeServiceSessionDefinition({ ...session, ...input }),
  );
  it.effect('round-trips both grants and accepts a read-only subset', () =>
    Effect.gen(function* () {
      const spec = Schema.decodeUnknownSync(ReleaseSpecSchema)(
        JSON.parse(JSON.stringify(makeReleaseSpec(mail))),
      );
      expect(spec.actors.member?.contracts).toEqual({
        sendMessage: 2,
        reportAbuse: 1,
      });
      expect(lock.identityBindings).toEqual(binding);
      expect(readOnly.contracts).toEqual({});
      yield* validateServiceSessionLock({
        ...input,
        serviceSessionLock: lock,
      }).pipe(Effect.provideService(System, system));
      yield* validateServiceSessionLock({
        ...input,
        serviceSessionLock: readOnly,
      }).pipe(Effect.provideService(System, system));
    }),
  );
  it.effect.each([
    {
      name: 'wrong owner',
      serviceSessionLock: { ...lock, serviceName: 'other' },
    },
    {
      name: 'sessionless Actor',
      serviceSessionLock: { ...readOnly, actorName: 'inbox' },
    },
    {
      name: 'missing read-only identity',
      serviceSessionLock: { ...readOnly, identity: {} },
    },
    {
      name: 'private mutation',
      serviceSessionLock: { ...lock, ...privateGrant },
      extra: missingModel,
    },
  ])('refuses $name', row =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(
        validateServiceSessionLock({
          ...input,
          serviceSessionLock: row.serviceSessionLock,
        }).pipe(Effect.provideService(System, system)),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: {
          code: 'service-session-lock-unsupported',
          ...('extra' in row ? { extra: row.extra } : {}),
        },
      });
    }),
  );
});
