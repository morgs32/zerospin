import { it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import { describe, expect, vi } from 'vitest';

import {
  aggregateCommandProducer,
  serviceCommandProducer,
} from '../../src/commandOperations/recordedCommandProducer.ts';
import { prepareRecordedServiceDelivery } from '../../src/ServiceChain/prepareRecordedServiceDelivery.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';

vi.mock('../../src/workerConfiguration/workerConfiguration.js', () => ({
  readExecutingSystemSpec: vi.fn(),
}));

const key = { systemId: 'shopping', serviceName: 'reservations' };
const command = {
  serviceName: 'reservations',
  serviceVersion: 1,
  commandName: 'reserve',
  contractVersion: 1,
  payload: '{}',
} as const;

const source = {
  systemId: key.systemId,
  aggregateName: 'cart',
  aggregateId: 'cart_1',
};
const position = { sourceIndex: 7, operationIndex: 0 };
const openChain = makeProvisionedInMemorySqljsDb({
  dbConfig: serviceChainDbConfig,
});
const unavailable = makeZerospinError('command-admission-release-unavailable');
const checkpoints = serviceChainDbConfig.schema.recordedCommandCheckpoints;

const unsafe = Number.MAX_SAFE_INTEGER + 1;

describe('Recorded Service delivery', () => {
  it.effect.each([
    {
      reason: 'assigned id',
      command: { ...command, id: 'cmd_forged' },
      code: 'service-produced-command-invalid',
    },
    {
      reason: 'wrong system',
      source: { ...source, systemId: 'other' },
      code: 'service-command-producer-mismatch',
    },
    { reason: 'empty system', source: { ...source, systemId: '' } },
    { reason: 'empty name', source: { ...source, aggregateName: '' } },
    { reason: 'empty id', source: { ...source, aggregateId: '' } },
    {
      reason: 'ambiguous producer',
      source: { ...source, serviceName: 'cart' },
    },
    { reason: 'zero source', position: { ...position, sourceIndex: 0 } },
    {
      reason: 'fractional source',
      position: { ...position, sourceIndex: 1.5 },
    },
    { reason: 'unsafe source', position: { ...position, sourceIndex: unsafe } },
    {
      reason: 'negative operation',
      position: { ...position, operationIndex: -1 },
    },
    {
      reason: 'fractional operation',
      position: { ...position, operationIndex: 0.5 },
    },
    {
      reason: 'unsafe operation',
      position: { ...position, operationIndex: unsafe },
    },
  ])(
    'rejects $reason before requesting fresh admission',
    ({ reason, code = 'service-command-producer-invalid', ...change }) =>
      Effect.gen(function* () {
        const db = yield* openChain;
        const activate = vi.fn(() => Promise.resolve());
        const chain = { db, key, activate };
        const validate = vi.fn(() => Effect.fail(unavailable));
        const delivery = { source, position, command, ...change };
        const error = yield* Effect.exit(
          prepareRecordedServiceDelivery(
            chain,
            aggregateCommandProducer,
            delivery,
            validate,
          ),
        );
        expect(Exit.findError(error), reason).toMatchObject({
          success: { code },
        });
        expect(activate).not.toHaveBeenCalled();
        expect(validate).not.toHaveBeenCalled();
        expect(db.select().from(checkpoints).all()).toEqual([]);
      }),
  );

  it.effect(
    'requires a fresh grant only until a concurrent delivery commits',
    () =>
      Effect.gen(function* () {
        const db = yield* openChain;
        const activate = vi.fn(() => Promise.resolve());
        const chain = { db, key, activate };
        const source = { systemId: key.systemId, serviceName: 'checkout' };
        const delivery = { source, position, command };
        const validate = vi.fn(() => Effect.fail(unavailable));
        const error = yield* Effect.exit(
          prepareRecordedServiceDelivery(
            chain,
            serviceCommandProducer,
            delivery,
            validate,
          ),
        );
        expect(Result.getOrThrow(Exit.findError(error))).toBe(unavailable);
        expect(activate).toHaveBeenCalledOnce();
        expect(validate).toHaveBeenCalledExactlyOnceWith(
          command,
          serviceCommandProducer.address(source),
          position,
        );
        expect(db.select().from(checkpoints).all()).toEqual([]);

        const checkpoint = {
          source: serviceCommandProducer.address(source),
          ...position,
          destinationIndex: 9,
        };
        validate.mockImplementationOnce(() => {
          db.insert(checkpoints).values(checkpoint).run();
          return Effect.fail(unavailable);
        });
        const raced = yield* prepareRecordedServiceDelivery(
          chain,
          serviceCommandProducer,
          delivery,
          validate,
        );
        expect(raced.registered).toBeUndefined();
        expect(validate).toHaveBeenCalledTimes(2);
        validate.mockClear();
        const retry = yield* prepareRecordedServiceDelivery(
          chain,
          serviceCommandProducer,
          delivery,
          validate,
        );
        expect(retry).toEqual(raced);
        expect(validate).not.toHaveBeenCalled();
        expect(db.select().from(checkpoints).all()).toEqual([checkpoint]);
      }),
  );
});
