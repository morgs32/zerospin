import { it } from '@effect/vitest';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { Effect, Exit } from 'effect';
import { describe, expect } from 'vitest';

import { openTestDb } from '../../../../tests/support/openTestDb.ts';
import { transitionAgentNodeProducerTx } from '../../src/agentNodeProducer/transitionAgentNodeProducerTx.ts';
import { admitAggregateAgentCommandTx } from '../../src/AggregateChain/admitAggregateAgentCommandTx.ts';
import { admitDirectAggregateCommandTx } from '../../src/AggregateChain/admitDirectAggregateCommandTx.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { readAdmittedAggregateCommand } from '../../src/AggregateChain/readAdmittedAggregateCommand.ts';
import { admitDirectServiceCommandTx } from '../../src/ServiceChain/admitDirectServiceCommandTx.ts';
import { admitServiceAgentCommandTx } from '../../src/ServiceChain/admitServiceAgentCommandTx.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';
import { aggregateExpiryV1 } from '../declarations/agents/aggregateExpiryV1.ts';
import { serviceExpiryV1 } from '../declarations/agents/serviceExpiryV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';
import { expireScheduledReservationV1 } from '../declarations/contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { reservationsWithUnscheduledExpiryV1 } from './reservationsWithUnscheduledExpiryV1.ts';

const spec = makeSystemSpec({
  system: makeSystem({
    name: 'scheduled',
    aggregates: {
      'agent-account': {
        releases: { 1: agentAccountV1 },
        agents: { 'aggregate-expiry': aggregateExpiryV1 },
      },
    },
    services: {
      'agent-reservations': {
        releases: { 1: reservationsWithUnscheduledExpiryV1 },
        agents: { 'service-expiry': serviceExpiryV1 },
      },
    },
  }),
});
const payload = JSON.stringify({ resourceId: 'arv_one', dueAt: 120 });
const invalid = 'command-admission-grant-invalid';

describe('AggregateChain scheduled command admission', () => {
  const { agentNodeProducers, commands, commandProgress } =
    aggregateChainDbConfig.schema;
  const address = { aggregateName: 'agent-account', aggregateId: 'acc_one' };
  const key = { ...address, systemId: 'sys_one' };
  const producer = { agentName: 'aggregate-expiry', agentVersion: 1 };
  const source = { ...key, agentName: producer.agentName };
  const input = {
    ...address,
    aggregateVersion: 1,
    commandName: 'expireScheduledReservation',
    contractVersion: 1,
    payload,
  };

  const openChain = Effect.gen(function* () {
    const db = yield* openHarnessDb(aggregateChainDbConfig);
    db.insert(commandProgress)
      .values({
        singleton: 1,
        aggregateName: address.aggregateName,
        admittedThroughIndex: 0,
        compactedThroughIndex: 0,
        finalizedThroughIndex: 0,
        lastUuidV7: null,
      })
      .run();
    yield* transitionAgentNodeProducerTx(db, producer, 'activate');
    return db;
  });

  it.effect('refuses a direct System invocation', () =>
    Effect.gen(function* () {
      const db = yield* openChain;
      const rejected = yield* Effect.exit(
        admitDirectAggregateCommandTx(db, {
          key,
          command: {
            ...input,
            kind: 'actor',
            origin: 'system',
            actorName: 'system',
            actorVersion: 1,
          },
          systemSpec: spec,
        }),
      );
      expect(Exit.findErrorOption(rejected)).toMatchObject({
        value: { code: invalid },
      });
      expect(db.select().from(commands).all()).toEqual([]);
      expect(
        db.select().from(commandProgress).get()?.admittedThroughIndex,
      ).toBe(0);
      expect(db.select().from(agentNodeProducers).get()?.lastPushIndex).toBe(0);
    }),
  );

  it.effect('refuses a missing dueAt before advancing the producer', () =>
    Effect.gen(function* () {
      const db = yield* openChain;
      const command = {
        ...input,
        ...producer,
        kind: 'agent',
        payload: '{"resourceId":"arv_one"}',
      } as const;
      const refusal = yield* Effect.exit(
        admitAggregateAgentCommandTx(
          db,
          { key, source, command, pushIndex: 1 },
          spec,
        ),
      );
      expect(Exit.findErrorOption(refusal)).toMatchObject({
        value: { code: 'aggregate-chain-command-invalid' },
      });
      expect(db.select().from(commands).all()).toEqual([]);
      expect(
        db.select().from(commandProgress).get()?.admittedThroughIndex,
      ).toBe(0);
      expect(db.select().from(agentNodeProducers).get()?.lastPushIndex).toBe(0);
    }),
  );

  it.effect(
    'retires the producer without revoking replay of its admitted command',
    () =>
      Effect.gen(function* () {
        const db = yield* openChain;
        const command = { ...input, ...producer, kind: 'agent' } as const;
        expect(
          yield* admitAggregateAgentCommandTx(
            db,
            { key, source, command, pushIndex: 1 },
            spec,
          ),
        ).toEqual({ agentVersion: 1, acknowledgedPushIndex: 1 });
        const conflict = yield* Effect.flip(
          admitAggregateAgentCommandTx(
            db,
            {
              key,
              source,
              command: { ...command, payload: command.payload + ' ' },
              pushIndex: 1,
            },
            undefined,
          ),
        );
        expect(conflict).toMatchObject({ code: 'node-admission-conflict' });
        expect(db.select().from(agentNodeProducers).get()?.lastPushIndex).toBe(
          1,
        );
        yield* transitionAgentNodeProducerTx(db, producer, 'retire');
        const retired = yield* Effect.exit(
          admitAggregateAgentCommandTx(
            db,
            { key, source, command, pushIndex: 2 },
            spec,
          ),
        );
        expect(Exit.findErrorOption(retired)).toMatchObject({
          value: { code: 'agent-node-producer-version-conflict' },
        });
        const rows = db.select().from(commands).all();
        expect(rows).toMatchObject([{ ...producer, payload, pushIndex: 1 }]);
        const admitted = readAdmittedAggregateCommand(rows[0]!, key);
        if (admitted.kind !== 'agent') {
          throw new Error('Expected an admitted Agent command');
        }
        const decoded = yield* decodeAndAdaptPayload(
          expireScheduledReservationV1,
          {
            command: admitted,
          },
        );
        expect(decoded).toEqual({ resourceId: 'arv_one', dueAt: 120 });
        const resources = yield* openTestDb({
          agentReservation: agentReservationV1,
        });
        resources.db
          .insert(agentReservationV1.drizzleSchema)
          .values(
            yield* agentReservationV1.table.encodeRow({
              id: 'arv_one',
              expiresAt: 120,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            }),
          )
          .run();
        const replay = yield* expireScheduledReservationV1.evaluate({
          command: { ...admitted, payload: decoded },
          claims: null,
          db: resources.readDb,
        });
        expect(replay.operations).toEqual([]);
      }),
  );
});

describe('ServiceChain scheduled command admission', () => {
  const { agentNodeProducers, commands, admissionPosition } =
    serviceChainDbConfig.schema;
  const key = { systemId: 'sys_one', serviceName: 'agent-reservations' };
  const producer = { agentName: 'service-expiry', agentVersion: 1 };
  const source = { ...key, agentName: producer.agentName };
  const input = {
    serviceName: key.serviceName,
    serviceVersion: 1,
    commandName: 'expireServiceReservation',
    contractVersion: 1,
    payload,
  };
  const malformed = 'decode-command-payload-failed';

  it.effect('refuses a direct System invocation', () =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(serviceChainDbConfig);
      yield* transitionAgentNodeProducerTx(db, producer, 'activate');
      const rejected = yield* Effect.exit(
        admitDirectServiceCommandTx(
          db,
          {
            key,
            command: {
              ...input,
              kind: 'actor',
              origin: 'system',
              actorName: 'system',
              actorVersion: 1,
            },
          },
          spec,
        ),
      );
      expect(Exit.findErrorOption(rejected)).toMatchObject({
        value: { code: invalid },
      });
      expect(db.select().from(commands).all()).toEqual([]);
      expect(db.select().from(admissionPosition).get()).toBeUndefined();
      expect(db.select().from(agentNodeProducers).get()?.lastPushIndex).toBe(0);
    }),
  );

  it.effect.each([
    {
      reason: 'an uninstalled Agent',
      registered: { ...spec, serviceAgents: {} },
      code: invalid,
    },
    {
      reason: 'a mismatched producer',
      change: { agentName: 'other' },
      code: 'service-command-producer-mismatch',
    },
    {
      reason: 'an inactive Agent version',
      change: { agentVersion: 2 },
      code: 'agent-node-producer-version-conflict',
    },
    {
      reason: 'an ordinary contract',
      change: {
        commandName: 'changeServiceReservation',
        payload:
          '{"action":"create","reservationId":"arv_one","expiresAt":120}',
      },
      code: invalid,
    },
    {
      reason: 'an Agent contract outside the schedule',
      change: {
        commandName: 'observeReservationExpiry',
        payload: '{"resourceId":"rsv_one","dueAt":120}',
      },
      code: invalid,
    },
    {
      reason: 'a different contract version',
      change: { contractVersion: 2 },
      code: invalid,
    },
    { reason: 'Agent claims', change: { claims: {} }, code: invalid },
    {
      reason: 'a resource ID for another model',
      change: { payload: '{"resourceId":"other_one","dueAt":120}' },
      code: malformed,
    },
    {
      reason: 'a fractional dueAt',
      change: { payload: '{"resourceId":"arv_one","dueAt":1.5}' },
      code: malformed,
    },
    {
      reason: 'an extra payload field',
      change: { payload: '{"resourceId":"arv_one","dueAt":120,"extra":true}' },
      code: malformed,
    },
    {
      reason: 'a gap in pushIndex',
      pushIndex: 2,
      code: 'service-agent-producer-index-mismatch',
    },
  ])(
    'refuses $reason without consuming the next position',
    ({ change, code, registered = spec, pushIndex = 1 }) =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        yield* transitionAgentNodeProducerTx(db, producer, 'activate');
        const command = {
          ...input,
          ...producer,
          kind: 'agent',
          ...change,
        } as const;
        const refused = yield* Effect.exit(
          admitServiceAgentCommandTx(
            db,
            { key, source, command, pushIndex },
            registered,
          ),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(db.select().from(commands).all()).toEqual([]);
        expect(db.select().from(admissionPosition).get()).toBeUndefined();
        expect(db.select().from(agentNodeProducers).get()?.lastPushIndex).toBe(
          0,
        );
      }),
  );

  it.effect(
    'acknowledges a retry without a fresh installation lookup or a second admission',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        yield* transitionAgentNodeProducerTx(db, producer, 'activate');
        const command = { ...input, ...producer, kind: 'agent' } as const;
        const submission = { key, source, command, pushIndex: 1 };
        expect(yield* admitServiceAgentCommandTx(db, submission, spec)).toEqual(
          {
            agentVersion: 1,
            acknowledgedPushIndex: 1,
          },
        );
        expect(
          yield* admitServiceAgentCommandTx(db, submission, undefined),
        ).toEqual({ agentVersion: 1, acknowledgedPushIndex: 1 });
        const conflict = yield* Effect.exit(
          admitServiceAgentCommandTx(
            db,
            {
              ...submission,
              command: {
                ...command,
                payload: JSON.stringify({ resourceId: 'arv_one', dueAt: 121 }),
              },
            },
            undefined,
          ),
        );
        expect(Exit.findErrorOption(conflict)).toMatchObject({
          value: { code: 'node-admission-conflict' },
        });
        expect(db.select().from(agentNodeProducers).get()?.lastPushIndex).toBe(
          1,
        );
        expect(db.select().from(commands).all()).toMatchObject([
          { ...producer, payload, pushIndex: 1 },
        ]);
      }),
  );
});
