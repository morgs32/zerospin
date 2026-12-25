import { FailedContinuationPayloadSchema } from '@zerospin/core/contracts/ContinuationPayloadSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, isNull } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { ICommandDelivery } from '../commandOperations/makeCommandDeliveryQueue.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { CommandContinuationResponseSchema } from '../ownerOperations/ownerOperationSchema.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Commit the ordinary continuation and consume its pending handoff together. */
const admitCommandContinuationTx = makeTx(
  'ServiceChain.admitCommandContinuation',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    delivery: ICommandDelivery;
    continuation: typeof CommandContinuationResponseSchema.Type;
    key: { serviceName: string };
  },
) {
  const { delivery, continuation, key } = props;
  const { commandOperationOutbox } = serviceChainDbConfig.schema;
  const position = and(
    eq(commandOperationOutbox.serviceIndex, delivery.sourceIndex),
    eq(commandOperationOutbox.operationIndex, delivery.operationIndex),
  );
  const pending = tx
    .select()
    .from(commandOperationOutbox)
    .where(position)
    .get();
  if (pending === undefined) return;

  if (continuation !== null) {
    const { failure, ...input } = continuation;
    const serviceVersion = delivery.command.continuation?.ownerVersion;
    if (
      serviceVersion === undefined ||
      !delivery.command.continuation ||
      !delivery.destinationOutcome
    ) {
      return yield* makeZerospinError('command-continuation-unregistered');
    }
    const command = {
      ...input,
      serviceName: key.serviceName,
      serviceVersion,
      kind: 'continuation' as const,
      origin: 'command' as const,
      branch:
        delivery.destinationOutcome.result._tag === 'Success'
          ? ('onSuccess' as const)
          : ('onFailure' as const),
      declaration: delivery.command.continuation.declaration,
      sourceIndex: delivery.sourceIndex,
      operationIndex: delivery.operationIndex,
    };
    yield* appendServiceCommand(tx, command, failure);
  }
  tx.delete(commandOperationOutbox).where(position).run();
});

/** Hold a failed mapper result across a rolled-back child admission. */
export const admitCommandContinuation = Effect.fn(
  'ServiceChain.admitCommandContinuation',
)(function* (
  db: IDb<typeof serviceChainDbConfig>,
  props: {
    delivery: ICommandDelivery;
    continuation: typeof CommandContinuationResponseSchema.Type;
    key: { serviceName: string };
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { delivery, continuation, commitWithRecovery } = props;
  if (
    continuation?.payload === null &&
    delivery.continuationFailure === undefined
  ) {
    const encoded = yield* Schema.encodeEffect(
      Schema.fromJsonString(FailedContinuationPayloadSchema),
    )(continuation);
    const { commandOperationOutbox } = serviceChainDbConfig.schema;
    db.update(commandOperationOutbox)
      .set({ continuationFailure: encoded })
      .where(
        and(
          eq(commandOperationOutbox.serviceIndex, delivery.sourceIndex),
          eq(commandOperationOutbox.operationIndex, delivery.operationIndex),
          isNull(commandOperationOutbox.continuationFailure),
        ),
      )
      .run();
  }
  yield* admitCommandContinuationTx(db, props).pipe(commitWithRecovery);
});
