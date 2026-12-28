import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import { pick } from 'es-toolkit';

import { aggregateJournals } from '../Node/nodeJournals.ts';
import { makeNodeRetirement } from '../Node/nodeRetirement.ts';
import { makeAggregateNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { makeSessionDiscovery } from '../Node/sessionDiscovery.ts';

import {
  makeAggregateSharedWorkerRoutingKey,
  type IAggregateNodeRequest,
} from './aggregateNodeRequest.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';

const retirement = makeNodeRetirement({
  entries: 'aggregates',
  namespace: makeAggregateNodeNamespace,
  journals: aggregateJournals,
});
const discovery = makeSessionDiscovery(
  'aggregates',
  retirement.replaceProducer,
  retirement.assertProducer,
);

export interface IAggregateStorageScope {
  sessionKey: string;
  apiUrl: string;
  systemName: string;
  aggregateName: string;
  aggregateVersion: number;
  aggregateId: string;
  actorName: string;
  actorVersion: number;
  sessionName: string;
  userId: string;
  storageGeneration: number;
}
export type IAggregateAccessCleanup = (
  scope: IAggregateStorageScope,
) => Promise<void>;

// Once the attachment joins shared recovery or synchronization, only that
// operation may retire storage for its Actor decision.
export interface IAggregateOpening {
  scope: string;
  producerGeneration: number | undefined;
}

interface ISubject {
  request: IAggregateNodeRequest;
  aggregateId: string;
  revision: number;
  userId: string;
  storageGeneration: number;
}

// The routing key includes the endpoint, System, release, Actor, lock, session and Aggregate ID.
// This local counter fences old browser work. It says nothing about current access.
export function aggregateStorageLock(reference: string, userId: string) {
  return `zerospin:aggregate-storage:${reference}:${userId}`;
}

function applicationCleanup(
  subject: ISubject,
  cleanup?: IAggregateAccessCleanup,
) {
  if (!cleanup) return;
  const { request, aggregateId, userId } = subject;
  const {
    apiUrl,
    systemName,
    aggregateName,
    aggregateVersion,
    sessionName,
    lock,
  } = request;
  const { origin } = lock;
  if (origin.kind !== 'actor') {
    throw makeZerospinError('session-actor-mismatch');
  }
  return (storageGeneration: number, key: string) =>
    cleanup({
      apiUrl,
      systemName,
      aggregateName,
      aggregateVersion,
      aggregateId,
      sessionName,
      actorName: origin.actorName,
      actorVersion: origin.actorVersion,
      userId,
      storageGeneration,
      sessionKey: key,
    });
}

export const aggregateSessionDiscovery = {
  check: discovery.check,
  history: discovery.history,
  resolveDatabase: discovery.resolveDatabase,
  publish: retirement.publish,
  generation(reference: string, userId: string) {
    return retirement.generation(aggregateStorageLock(reference, userId));
  },
  producerGeneration: retirement.producerGeneration,
  advanceProducer: retirement.advanceProducer,
  reserve: retirement.reserve,
  async prepare(
    subject: ISubject,
    reference: string,
    cleanup?: IAggregateAccessCleanup,
  ): Promise<IAggregateOpening> {
    const scope = aggregateStorageLock(reference, subject.userId);
    // Protected commands already partitioned the earlier lock by local account.
    // Their originals still contain backend claims that this reader cannot reuse.
    const { lock, localAccountId, ...address } = subject.request;
    const protectedSession = Object.values(lock.contracts).some(
      contract => contract.protectedKeys?.length,
    );
    const previousReference = await hashNodeValue({
      request: {
        ...address,
        lock: pick(lock, ['sessionName', 'origin', 'models', 'contracts']),
        ...(protectedSession ? { localAccountId } : {}),
      },
      aggregateId: subject.aggregateId,
    });
    const previous = [previousReference];
    if (!protectedSession) {
      // An identity declaration alone did not bind unprotected commands to a login.
      previous.push(
        await makeAggregateSharedWorkerRoutingKey(
          { ...address, lock },
          subject.aggregateId,
        ),
      );
    }
    return retirement.prepare(
      subject,
      scope,
      previous.map(reference => ({
        reference,
        scope: aggregateStorageLock(reference, subject.userId),
      })),
      applicationCleanup(subject, cleanup),
    );
  },
  deny(
    subject: ISubject,
    reference: string,
    key: string,
    producerGeneration: number,
    cleanup?: IAggregateAccessCleanup,
    isCurrent?: () => boolean,
  ) {
    return retirement.clean(
      subject,
      aggregateStorageLock(reference, subject.userId),
      applicationCleanup(subject, cleanup),
      { key, producerGeneration, isCurrent },
    );
  },
  async find(
    request: IAggregateNodeRequest,
    aggregateId: string,
    revision: number,
  ) {
    return discovery.find(
      await makeAggregateSharedWorkerRoutingKey(request, aggregateId),
      revision,
    );
  },
  async remember(
    request: IAggregateNodeRequest,
    claims: Readonly<Record<string, unknown>>,
    aggregateId: string,
    revision: number,
    storageGeneration: number,
    proof?: IDevelopmentHistory,
  ) {
    const definition = await makeAggregateNodeDefinition(
      request,
      claims,
      aggregateId,
    );
    const reference = await makeAggregateSharedWorkerRoutingKey(
      request,
      aggregateId,
    );
    const userId = request.localAccountId;
    if (typeof userId !== 'string') {
      throw makeZerospinError('node-authentication-identity-mismatch');
    }
    const key = await sessionKey(definition.identity);
    await discovery.remember(
      reference,
      key,
      claims,
      userId,
      revision,
      proof,
      tx => retirement.assertCurrent(tx, key, storageGeneration),
    );
  },
};
