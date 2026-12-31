import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import type { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { nextCommandUuidV7 } from '@zerospin/core/contracts/nextCommandUuidV7';
import type { IServiceSubscriptionCommand } from '@zerospin/core/contracts/subscriptionCommand';
import type { ICommandAdmissionInput } from '@zerospin/core/contracts/types';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { encodeCommandProvenance } from '../commandProvenance.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Allocate and insert the next immutable source position in the admission transaction. */
export const appendServiceCommand = Effect.fn(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  command:
    | ICommandAdmissionInput<typeof EncodedServiceCommandSchema.Type>
    | (IServiceSubscriptionCommand & { serviceName: string }),
) {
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
  const now = Date.now();
  const lastUuidV7 = nextCommandUuidV7(progress?.lastUuidV7 ?? null, now);
  const admittedCommand = {
    ...(command.origin === 'subscription'
      ? { ...command, admittedAt: new Date(now) }
      : command),
    id: `cmd_${command.serviceName}_${lastUuidV7}` as const,
    serviceIndex,
  };
  const { serviceName: _serviceName, ...input } = admittedCommand;
  const row = yield* serviceChainDbConfig.tables.commands.encodeRow({
    ...input,
    ...encodeCommandProvenance(admittedCommand),
    serviceVersion:
      admittedCommand.origin === 'subscription'
        ? null
        : admittedCommand.serviceVersion,
    payload:
      admittedCommand.origin === 'subscription'
        ? JSON.stringify(admittedCommand.payload)
        : admittedCommand.payload,
    ...encodeCommandOutcomeColumns(null),
  });
  tx.insert(serviceChainDbConfig.schema.commands).values(row).run();
  tx.insert(admissionPosition)
    .values({ singleton: 1, lastIndex: serviceIndex, lastUuidV7 })
    .onConflictDoUpdate({
      target: admissionPosition.singleton,
      set: { lastIndex: serviceIndex, lastUuidV7 },
    })
    .run();
  if (
    command.origin === 'subscription' &&
    (tx.select().from(finalizedPosition).get()?.lastIndex ?? 0) + 1 ===
      serviceIndex
  ) {
    tx.insert(finalizedPosition)
      .values({
        singleton: 1,
        lastIndex: serviceIndex,
        compactedThroughIndex: 0,
      })
      .onConflictDoUpdate({
        target: finalizedPosition.singleton,
        set: { lastIndex: serviceIndex },
      })
      .run();
  }
  return admittedCommand;
});
