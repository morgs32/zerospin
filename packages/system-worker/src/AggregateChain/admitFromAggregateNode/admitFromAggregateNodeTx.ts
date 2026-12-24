import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { isIdentitySession } from '@zerospin/core/identity/sameSessionIdentity';
import {
  NodePushAdmissionSchema,
  type INodePushAdmission,
} from '@zerospin/core/Node/NodePushAdmissionSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import type { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { appendAggregateCommand } from '../appendAggregateCommand.js';
import { prepareAggregateAdmission } from '../prepareAggregateAdmission.js';
import type { IAdmittedAggregateCommand } from '../types.js';

import {
  advanceAggregateNodePushIndex,
  readAggregateNodeProducer,
  readLocalNodePush,
} from './aggregateNodePushIndex.js';

const isCommandId = Schema.is(NodePushAdmissionSchema.members[0].fields.id);

export const admitFromAggregateNodeTx = makeTx(
  'AggregateChain.admitFromAggregateNodeTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    entries: readonly {
      command: typeof AggregateNodePushSchema.Type;
      registered: ISystemSpec | undefined;
      admittedCommand?: IAdmittedAggregateCommand | undefined;
    }[];
    key: { systemId: string; aggregateId: string; aggregateName: string };
  },
) {
  const { entries, key } = props;
  const replies: INodePushAdmission[] = [];
  for (const entry of entries) {
    const { command, registered, admittedCommand } = entry;
    if (
      command.aggregateName !== key.aggregateName ||
      command.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    const producer = yield* readAggregateNodeProducer({ db: tx, command });
    if (
      !(yield* isNextNodePushIndex(
        producer?.lastPushIndex ?? 0,
        command.pushIndex,
      ))
    ) {
      // The synchronous lookup covers pushes appended within this page.
      // A concurrent append and compaction needs another read outside SQLite.
      const retained = admittedCommand ?? readLocalNodePush(tx, command);
      if (!retained) {
        if (!producer) {
          return yield* makeZerospinError('node-admission-checkpoint-invalid');
        }
        return yield* Effect.fail({
          _tag: 'ReadPublishedNodePush' as const,
          entry,
          producer,
        });
      }
      if (
        retained.kind !== 'actor' ||
        retained.nodeId !== command.nodeId ||
        retained.pushIndex !== command.pushIndex
      ) {
        return yield* makeZerospinError('node-admission-checkpoint-invalid');
      }
      if (
        retained.commandName !== command.commandName ||
        retained.contractVersion !== command.contractVersion ||
        retained.payload !== command.payload
      ) {
        return yield* makeZerospinError('node-admission-conflict');
      }
      if (producer?.lastPushIndex === command.pushIndex) {
        const id = producer.lastCommandId;
        if (!isCommandId(id) || retained.id !== id) {
          return yield* makeZerospinError('node-admission-checkpoint-invalid');
        }
        replies.push({ _tag: 'Admitted', id });
      } else {
        replies.push({ _tag: 'AlreadyAdmitted' });
      }
      continue;
    }
    // Recovery may have awaited an alarm after the policy read. Only fresh
    // positions can expire, and a refusal must not move the producer.
    if (
      isIdentitySession(command.claims) &&
      typeof command.claims.expiresAt === 'number' &&
      command.claims.expiresAt <= (yield* Clock.currentTimeMillis)
    ) {
      return yield* makeZerospinError('session-access-expired');
    }
    yield* prepareAggregateAdmission(tx, command, registered);
    const admitted = yield* appendAggregateCommand(tx, command);
    replies.push({ _tag: 'Admitted', id: admitted.id });
    yield* advanceAggregateNodePushIndex({ tx, command, id: admitted.id });
  }
  return replies;
});
