import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';

import { AggregateReleaseSchema } from '../aggregate/AggregateReleaseSchema.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { ITx } from '../drizzle/types.ts';
import { resolveModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { applyOperationTx } from './applyOperationTx.ts';
import { encodeOperation } from './encodeOperation.ts';
import { evaluatePreparedContract } from './make/constructContractRelease.ts';
import { makeContractReadDb } from './make/makeContractReadDb.ts';
import { prepareAggregateInvocation } from './prepare/prepareAggregateInvocation.ts';
import { prepareServiceInvocation } from './prepare/prepareServiceInvocation.ts';
import type {
  IAdmittedAggregateSubscriptionCommand,
  IAdmittedServiceSubscriptionCommand,
} from './subscriptionCommand.ts';
import type { IEncodedOperation } from './types.ts';

type ISubscriptionApplication = {
  tx: ITx;
  release: IAnyAggregateRelease | IAnyServiceRelease;
  aggregateId: string | undefined;
  command:
    | IAdmittedAggregateSubscriptionCommand
    | IAdmittedServiceSubscriptionCommand;
};

/** Apply one admitted input to this release. The caller owns the transaction and its checkpoint. */
export const applyAdmittedSubscriptionTx = Effect.fn(
  'applyAdmittedSubscriptionTx',
)(function* ({
  tx,
  release,
  aggregateId,
  command: admitted,
}: ISubscriptionApplication) {
  const isAggregate = Schema.is(AggregateReleaseSchema)(release);
  const {
    id: _id,
    admittedAt,
    payload,
    publisherName,
    publisherVersion,
  } = admitted;
  if (
    'aggregateIndex' in admitted
      ? !isAggregate ||
        admitted.aggregateName !== release.name ||
        admitted.aggregateId !== aggregateId
      : isAggregate ||
        admitted.serviceName !== release.name ||
        aggregateId !== undefined
  ) {
    return yield* makeZerospinError('contract-family-mismatch');
  }

  const { subscription: name } = payload;
  // A release that does not subscribe to this exact publisher advances with
  // no operations. Its scoped models must remain untouched.
  const subscription = Object.hasOwn(release.subscriptions, name)
    ? release.subscriptions[name]
    : undefined;
  if (
    !subscription ||
    subscription.version !== publisherVersion ||
    ('aggregate' in subscription
      ? subscription.aggregate.name
      : subscription.service.name) !== publisherName
  ) {
    return [];
  }

  let invocation;
  if (isAggregate && 'aggregateIndex' in admitted) {
    const {
      id: _id,
      aggregateName: _name,
      aggregateIndex: _index,
      admittedAt: _time,
      ...command
    } = structuredClone(admitted);
    invocation = yield* prepareAggregateInvocation({
      contract: release.subscriptions[name]!.contracts[command.commandName],
      command,
    });
  } else if (!isAggregate && 'serviceIndex' in admitted) {
    const {
      id: _id,
      serviceName: _name,
      serviceIndex: _index,
      admittedAt: _time,
      ...command
    } = structuredClone(admitted);
    invocation = yield* prepareServiceInvocation({
      contract: release.subscriptions[name]!.contracts[command.commandName],
      command,
    });
  } else {
    return yield* makeZerospinError('contract-family-mismatch');
  }
  const evaluated = yield* evaluatePreparedContract(
    invocation,
    makeContractReadDb({ db: tx, ...resolveModels(release) }),
  );
  const operations: Omit<IEncodedOperation, 'commandId'>[] = [];
  for (const [operationIndex, operation] of evaluated.operations.entries()) {
    if (!('model' in operation)) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    const applied = yield* applyOperationTx({
      tx,
      operation,
      appliedAt: admittedAt,
    });
    const encoded = yield* encodeOperation({
      commandId: admitted.id,
      operationIndex,
      operation: applied,
    });
    operations.push(Struct.omit(encoded, ['commandId']));
  }
  return operations;
});
