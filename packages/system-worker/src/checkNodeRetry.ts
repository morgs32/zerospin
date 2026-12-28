import type {
  AggregateNodePushSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import {
  NodePushAdmissionSchema,
  type INodePushAdmission,
} from '@zerospin/core/Node/NodePushAdmissionSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAdmittedAggregateCommand } from './AggregateChain/types.js';
import type { IServiceCommandOccurrence } from './ServiceChain/types.js';

const isCommandId = Schema.is(NodePushAdmissionSchema.members[0].fields.id);

/** Verified policy claims may renew. The producer, stable identity and submitted bytes may not. */
export const checkNodeRetry = Effect.fn('checkNodeRetry')(function* (props: {
  retained: IAdmittedAggregateCommand | IServiceCommandOccurrence;
  command:
    | typeof AggregateNodePushSchema.Type
    | typeof ServiceNodePushSchema.Type;
  producer: { lastPushIndex: number; lastCommandId: string | null };
}) {
  const { retained, command, producer } = props;
  if (
    retained.kind !== 'actor' ||
    retained.origin !== 'session' ||
    retained.nodeId !== command.nodeId ||
    retained.pushIndex !== command.pushIndex ||
    retained.actorName !== command.actorName ||
    retained.actorVersion !== command.actorVersion ||
    retained.sessionName !== command.sessionName ||
    !isEqual(retained.claims.identity, command.claims.identity) ||
    ('aggregateName' in command
      ? !('aggregateName' in retained) ||
        retained.aggregateName !== command.aggregateName ||
        retained.aggregateVersion !== command.aggregateVersion ||
        retained.aggregateId !== command.aggregateId
      : !('serviceName' in retained) ||
        retained.serviceName !== command.serviceName ||
        retained.serviceVersion !== command.serviceVersion)
  ) {
    return yield* makeZerospinError('node-admission-checkpoint-invalid');
  }
  if (
    retained.sessionId !== command.sessionId ||
    retained.sessionIndex !== command.sessionIndex ||
    retained.commandName !== command.commandName ||
    retained.contractVersion !== command.contractVersion ||
    retained.payload !== command.payload
  ) {
    return yield* makeZerospinError('node-admission-conflict');
  }
  if (producer.lastPushIndex !== command.pushIndex) {
    return { _tag: 'AlreadyAdmitted' } satisfies INodePushAdmission;
  }
  if (
    !isCommandId(producer.lastCommandId) ||
    retained.id !== producer.lastCommandId
  ) {
    return yield* makeZerospinError('node-admission-checkpoint-invalid');
  }
  return { _tag: 'Admitted', id: retained.id } satisfies INodePushAdmission;
});
