import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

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
  kind: 'system',
  serviceName: 'reservations',
  serviceVersion: 1,
  commandName: 'reserve',
  contractVersion: 1,
  payload: '{}',
} as const;
const position = { sourceIndex: 7, operationIndex: 0 };

it('rejects invalid recorded deliveries before requesting fresh admission', async () => {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: serviceChainDbConfig }),
  );
  const source = {
    systemId: key.systemId,
    aggregateName: 'cart',
    aggregateId: 'cart_1',
  };
  const delivery = { source, position, command };
  const unavailable = makeZerospinError(
    'command-admission-release-unavailable',
  );
  const validateFresh = vi.fn(() => Effect.fail(unavailable));
  for (const [input, code] of [
    [
      { ...delivery, command: { ...command, id: 'invalid' } },
      'service-produced-command-invalid',
    ],
    [
      { ...delivery, position: { ...position, sourceIndex: 0 } },
      'service-command-producer-invalid',
    ],
    [
      { ...delivery, source: { ...source, systemId: 'other' } },
      'service-command-producer-mismatch',
    ],
  ] as const) {
    const error = await Effect.runPromise(
      prepareRecordedServiceDelivery(
        db,
        key,
        aggregateCommandProducer,
        input,
        validateFresh,
      ).pipe(Effect.flip),
    );
    expect(error).toMatchObject({ code });
  }
  expect(validateFresh).not.toHaveBeenCalled();
  const error = await Effect.runPromise(
    prepareRecordedServiceDelivery(
      db,
      key,
      aggregateCommandProducer,
      delivery,
      validateFresh,
    ).pipe(Effect.flip),
  );
  expect(error).toBe(unavailable);
  expect(validateFresh).toHaveBeenCalledExactlyOnceWith(command);
});

it('skips fresh release validation when the source operation already has a mapping', async () => {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: serviceChainDbConfig }),
  );
  const source = { systemId: key.systemId, serviceName: 'checkout' };
  db.insert(serviceChainDbConfig.schema.recordedCommandAdmissions)
    .values({
      source: serviceCommandProducer.address(source),
      ...position,
      destinationIndex: 9,
    })
    .run();
  const validateFresh = vi.fn(() =>
    Effect.fail(makeZerospinError('command-admission-release-unavailable')),
  );
  const { registered } = await Effect.runPromise(
    prepareRecordedServiceDelivery(
      db,
      key,
      serviceCommandProducer,
      { source, position, command },
      validateFresh,
    ),
  );
  expect(registered).toBeUndefined();
  expect(validateFresh).not.toHaveBeenCalled();
});
