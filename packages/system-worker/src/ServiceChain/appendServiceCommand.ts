import type { RetainedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { nextCommandUuidV7 } from '@zerospin/core/contracts/nextCommandUuidV7';
import type { ICommandAdmissionInput } from '@zerospin/core/contracts/types';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, type PublicFailureSchema } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { encodeServiceCommandProvenance } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Allocate and insert the next immutable source position in the admission transaction. */
export const appendServiceCommand = Effect.fn(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  command: ICommandAdmissionInput<typeof RetainedServiceCommandSchema.Type>,
  payloadFailure: typeof PublicFailureSchema.Type | null = null,
) {
  if ((command.payload === null) !== (payloadFailure !== null)) {
    return yield* makeZerospinError('service-command-payload-failure-invalid');
  }
  const { admissionPosition, finalizedPosition } = serviceChainDbConfig.schema;
  const progress = tx.select().from(admissionPosition).get();
  const admittedThrough = progress?.lastIndex ?? 0;
  const compactedThrough =
    tx.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0;
  if (admittedThrough - compactedThrough >= 64) {
    return yield* makeZerospinError({
      code: 'service-admission-backlog-full',
      extra: { retryable: true },
    });
  }
  const serviceIndex = admittedThrough + 1;
  if (!Number.isSafeInteger(serviceIndex)) {
    return yield* makeZerospinError('service-input-index-exhausted');
  }
  const lastUuidV7 = nextCommandUuidV7(
    progress?.lastUuidV7 ?? null,
    Date.now(),
  );
  const admittedCommand = {
    ...command,
    id: `cmd_${command.serviceName}_${lastUuidV7}` as const,
    serviceIndex,
  };
  const { serviceName: _serviceName, ...input } = admittedCommand;
  const row = yield* serviceChainDbConfig.tables.commands.encodeRow({
    ...input,
    ...encodeServiceCommandProvenance(admittedCommand),
    outcome: null,
    payloadFailure,
  });
  tx.insert(serviceChainDbConfig.schema.commands).values(row).run();
  tx.insert(admissionPosition)
    .values({ singleton: 1, lastIndex: serviceIndex, lastUuidV7 })
    .onConflictDoUpdate({
      target: admissionPosition.singleton,
      set: { lastIndex: serviceIndex, lastUuidV7 },
    })
    .run();
  return admittedCommand;
});
