import { AdmittedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IResourceDbConfig, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import { type serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import * as Clock from 'effect/Clock';
import * as Schema from 'effect/Schema';

import { readServiceMaterializationHead } from '../readServiceMaterializationHead.js';

/** Validate occurrence authority and contiguous progress before reading admitted input. */
export const readServiceOccurrenceTx = makeFn(
  'ServiceVersionRepo.readServiceOccurrenceTx',
)(function* (
  tx: ITx<
    IResourceDbConfig<IAnyModels, typeof serviceVersionRepoDbConfig.tables>
  >,
  row: IServiceCommandOccurrence,
  key: {
    systemId: string;
    serviceName: string;
    serviceVersion: number;
  },
  mode: 'original' | 'replay',
) {
  if (row.serviceName !== key.serviceName) {
    return yield* makeZerospinError('service-command-owner-mismatch');
  }
  if (
    mode === 'original' &&
    (row.origin === 'subscription' || row.serviceVersion !== key.serviceVersion)
  ) {
    return yield* makeZerospinError('service-original-version-mismatch');
  }
  if (
    mode === 'replay' &&
    row.origin !== 'subscription' &&
    row.outcome === null
  ) {
    return yield* makeZerospinError('service-replay-command-pending');
  }
  const materializationHead = readServiceMaterializationHead(tx);
  const cursor = materializationHead.serviceIndex;
  if (!Number.isSafeInteger(row.serviceIndex) || row.serviceIndex < 1) {
    return yield* makeZerospinError('service-execution-gap');
  }
  if (row.serviceIndex <= cursor) return;
  if (row.serviceIndex !== cursor + 1) {
    return yield* makeZerospinError({
      code: 'service-execution-gap',
      message: 'Admitted history is not contiguous',
    });
  }
  const decodedSourceCommand = yield* Schema.decodeUnknownEffect(
    Schema.toType(AdmittedServiceCommandSchema),
  )(row, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-input-invalid',
      prefix: 'Invalid admitted occurrence',
    }),
  );
  const finalizedAt =
    decodedSourceCommand.origin === 'subscription'
      ? decodedSourceCommand.admittedAt
      : mode === 'original'
        ? new Date(yield* Clock.currentTimeMillis)
        : decodedSourceCommand.outcome?.finalizedAt;
  if (finalizedAt === undefined) {
    return yield* makeZerospinError('service-replay-command-pending');
  }
  return {
    command:
      decodedSourceCommand.origin === 'subscription'
        ? decodedSourceCommand
        : { ...decodedSourceCommand, outcome: null },
    materializationHead,
    finalizedAt,
  };
});
