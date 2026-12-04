import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { admitFromServiceChainTx } from '../../src/ServiceChain/admitRecordedServiceCommandTx.ts';
import {
  aggregateCommandProducer,
  prepareRecordedServiceDelivery,
  serviceCommandProducer,
} from '../../src/ServiceChain/prepareRecordedServiceDelivery.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';

vi.mock('../../src/workerConfiguration/workerConfiguration.js', () => ({
  readExecutingSystemSpec: vi.fn(),
}));

const key = { systemId: 'shopping', serviceName: 'reservations' };
const command = {
  kind: 'system',
  id: 'cmd_reserve',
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

it('reports a conflict when a retained producer position changes command ID or destination Service', async () => {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: serviceChainDbConfig }),
  );
  const source = { systemId: key.systemId, serviceName: 'checkout' };
  const retained = await Effect.runPromise(
    serviceChainDbConfig.tables.recordedCommandAdmissions.encodeRow({
      commandId: command.id,
      source: JSON.stringify([source.systemId, source.serviceName]),
      ...position,
      command,
      destinationIndex: 9,
    }),
  );
  db.insert(serviceChainDbConfig.schema.recordedCommandAdmissions)
    .values(retained)
    .run();
  const validateFresh = vi.fn(() =>
    Effect.fail(makeZerospinError('command-admission-release-unavailable')),
  );
  for (const changed of [
    { ...command, id: 'cmd_changed' },
    { ...command, serviceName: 'other' },
  ]) {
    const { delivery, registered } = await Effect.runPromise(
      prepareRecordedServiceDelivery(
        db,
        key,
        serviceCommandProducer,
        { source, position, command: changed },
        validateFresh,
      ),
    );
    const conflict = await Effect.runPromise(
      admitFromServiceChainTx(db, { ...delivery, key }, registered).pipe(
        Effect.flip,
      ),
    );
    expect(conflict).toMatchObject({
      code: 'service-recorded-command-conflict',
    });
  }
  expect(validateFresh).not.toHaveBeenCalled();
});
