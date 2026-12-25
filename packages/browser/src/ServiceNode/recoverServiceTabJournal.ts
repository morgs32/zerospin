import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import * as Schema from 'effect/Schema';

import { serviceJournals } from '../Node/nodeJournals.ts';
import {
  makeTabJournal,
  recoverTabJournal,
  type ITabJournal,
  type ITabJournalCapture,
} from '../stagedCommandJournal/tabJournal.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import { receiveCommandRows } from './receiveCommandRows.ts';
import type { IServiceNodeRequest } from './serviceNodeRequest.ts';
import type { ServiceNodeSynchronization } from './ServiceNodeSynchronization.ts';

const OriginalSchema = ServiceNodeCommandSchema.members[0];
export type IServiceTabJournal = ITabJournal<typeof OriginalSchema.Type>;

export function makeServiceTabJournal(props: {
  request: IServiceNodeRequest;
  userId: string;
  boundClaims: Readonly<Record<string, unknown>> | undefined;
  isCurrent(): boolean;
}): ITabJournalCapture<typeof OriginalSchema.Type> {
  const { request, userId, boundClaims, isCurrent } = props;
  return makeTabJournal({
    prefix: 'service',
    localAccountId: request.localAccountId,
    userId,
    boundClaims,
    isCurrent,
    decode: Schema.decodeUnknownSync(OriginalSchema, {
      onExcessProperty: 'error',
    }),
    journalKey: serviceJournals.journalKey,
    async sessionKey(claims) {
      const definition = await makeServiceNodeDefinition(request, claims);
      return sessionKey(definition.identity);
    },
  });
}

export function recoverServiceTabJournal(props: {
  node: ServiceNode;
  synchronization: ServiceNodeSynchronization;
  nodeId: string;
  storageGeneration: number;
  claims: Readonly<Record<string, unknown>>;
  journal: IServiceTabJournal;
  signal: AbortSignal;
  assertCurrent(): void;
  checkSelection(): Promise<void>;
}) {
  const {
    node,
    synchronization,
    nodeId,
    storageGeneration,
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
    storageGeneration,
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
