import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import * as Schema from 'effect/Schema';

import {
  makeTabJournal,
  recoverTabJournal,
  type ITabJournal,
  type ITabJournalCapture,
} from '../stagedCommandJournal/tabJournal.ts';

import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
import type { AggregateNodeSynchronization } from './AggregateNodeSynchronization.ts';
import { aggregateJournalKey } from './clearAggregateJournals.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';
import { receiveCommandRows } from './receiveCommandRows.ts';

const OriginalSchema = AggregateNodeCommandSchema.members[0];
export type IAggregateTabJournal = ITabJournal<typeof OriginalSchema.Type>;

export function makeAggregateTabJournal(props: {
  request: IAggregateNodeRequest & { localAccountId: string };
  aggregateId: string;
  storageGeneration: number;
  userId: string;
  boundClaims: Readonly<Record<string, unknown>> | undefined;
  isCurrent(): boolean;
}): ITabJournalCapture<typeof OriginalSchema.Type> {
  const {
    request,
    aggregateId,
    storageGeneration,
    userId,
    boundClaims,
    isCurrent,
  } = props;
  return makeTabJournal({
    prefix: 'aggregate',
    localAccountId: request.localAccountId,
    userId,
    boundClaims,
    isCurrent,
    decode: Schema.decodeUnknownSync(OriginalSchema, {
      onExcessProperty: 'error',
    }),
    journalKey: key => aggregateJournalKey(key, storageGeneration),
    async sessionKey(claims) {
      const definition = await makeAggregateNodeDefinition(
        request,
        claims,
        aggregateId,
      );
      return sessionKey(definition.identity);
    },
  });
}

export function recoverAggregateTabJournal(props: {
  node: AggregateNode;
  synchronization: AggregateNodeSynchronization;
  nodeId: string;
  claims: Readonly<Record<string, unknown>>;
  journal: IAggregateTabJournal;
  signal: AbortSignal;
  assertCurrent(): void;
  checkSelection(): Promise<void>;
}) {
  const {
    node,
    synchronization,
    nodeId,
    claims,
    journal,
    signal,
    assertCurrent,
    checkSelection,
  } = props;
  return recoverTabJournal({
    journal,
    claims,
    nodeId,
    signal,
    assertCurrent,
    checkSelection,
    original: OriginalSchema,
    receive: rows =>
      receiveCommandRows({
        node,
        synchronization,
        expectedNodeId: nodeId,
        check: assertCurrent,
        rows,
      }),
  });
}
