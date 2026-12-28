import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import {
  getAggregateSelectionSubscriptions,
  requireDeclaredSelection,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { readSelectionPosition } from '../commandOperations/selectionAssignments.js';
import {
  checkSelectionRetry,
  encodeSelectionPayload,
  matchesPublication,
  type AggregateSelectionDeliverySchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { readServiceCommand } from './readServiceCommand.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { serviceChainName } from './serviceChainName.js';

type IAdmission = {
  delivery: typeof AggregateSelectionDeliverySchema.Type;
  key: typeof serviceChainName.keyCodec.Type;
  registered: ISystemSpec;
};

// Admission and assignment reads both recheck the source and Chain addresses
// against the consuming release's accepted declaration.
export function requireAggregateSelection(
  props: Omit<IAdmission, 'delivery'> & {
    delivery: Pick<IAdmission['delivery'], 'source' | 'binding'>;
  },
) {
  const { delivery, key, registered } = props;
  const { source } = delivery;
  if (source.systemId !== key.systemId) {
    return Effect.fail(makeZerospinError('selection-binding-mismatch'));
  }
  const address = {
    ...source,
    ...key,
    serviceVersion: delivery.binding.serviceVersion,
  };
  return requireDeclaredSelection({
    key: address,
    subscriptions: getAggregateSelectionSubscriptions(registered, address),
    binding: delivery.binding,
  });
}

// Racing offers serialize here after recovery is armed.
const admitAggregateSelectionTx = makeTx(
  'ServiceChain.admitAggregateSelectionTx',
)(function* (tx: ITx<typeof serviceChainDbConfig>, props: IAdmission) {
  const { delivery, registered } = props;
  const { input } = delivery;
  const binding = yield* requireAggregateSelection(props);
  const actor =
    registered.aggregates[binding.aggregateName]?.actorVersions[
      binding.actorName
    ]?.[binding.actorVersion];
  if (!matchesPublication(actor, input)) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const prior = yield* readSelectionPosition({ tx, binding, input });
  if (prior) return { assignment: { binding, ...prior }, retry: true };

  const { serviceName, serviceVersion } = binding;
  const consumer = registered.services[serviceName];
  const release = consumer?.releases[serviceVersion];
  const actorVersion = release?.actors.system;
  const commandName = selectionCommandName(binding.namespace);
  if (
    actorVersion === undefined ||
    release?.contracts[commandName] !== 1 ||
    consumer?.actorVersions.system?.[actorVersion]?.contracts[commandName] !== 1
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  const payload = yield* encodeSelectionPayload(binding, input);
  const admitted = yield* appendServiceCommand(tx, {
    serviceName,
    serviceVersion,
    kind: 'actor',
    origin: 'selection',
    actorName: 'system',
    actorVersion,
    sourceIndex: input.sourceIndex,
    commandName,
    contractVersion: 1,
    payload,
  });
  const position = {
    id: admitted.id,
    destinationIndex: admitted.serviceIndex,
    sourceIndex: input.sourceIndex,
  };
  tx.insert(serviceChainDbConfig.schema.selectionAssignments)
    .values({ ...binding, ...position })
    .run();
  return { assignment: { binding, ...position }, retry: false };
});

export const admitAggregateSelection = Effect.fn(
  'ServiceChain.admitAggregateSelection',
)(function* (
  props: IAdmission & {
    db: IDb<typeof serviceChainDbConfig>;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { db, commitWithRecovery, delivery, key, registered } = props;
  const { assignment, retry } = yield* admitAggregateSelectionTx(db, {
    delivery,
    key,
    registered,
  }).pipe(commitWithRecovery);
  if (retry && delivery.input._tag === 'Delta') {
    const retained = yield* readServiceCommand(
      db,
      key,
      assignment.destinationIndex,
    );
    yield* checkSelectionRetry({
      binding: assignment.binding,
      id: assignment.id,
      input: delivery.input,
      retained,
    });
  }
  return assignment;
});
