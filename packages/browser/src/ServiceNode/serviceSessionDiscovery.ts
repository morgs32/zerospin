import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import { mapValues, omit, pick } from 'es-toolkit';

import { serviceJournals } from '../Node/nodeJournals.ts';
import { makeNodeRetirement } from '../Node/nodeRetirement.ts';
import { makeServiceNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { makeSessionDiscovery } from '../Node/sessionDiscovery.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import type { IServiceNodeRequest } from './serviceNodeRequest.ts';

// References belong to the current login revision and are cleared at each
// account switch. Keep this address stable across changes to worker routing.
const serviceReference = (request: IServiceNodeRequest) =>
  hashNodeValue(omit(request, ['localAccountId']));

export const serviceStorageLock = (routingKey: string) =>
  'zerospin:service-storage:' + routingKey;

const retirement = makeNodeRetirement({
  entries: 'services',
  namespace: makeServiceNodeNamespace,
  journals: serviceJournals,
});
const discovery = makeSessionDiscovery(
  'services',
  retirement.replaceProducer,
  retirement.assertProducer,
);
export const serviceSessionDiscovery = {
  ...retirement,
  async prepare(
    subject: {
      request: IServiceNodeRequest;
      revision: number;
      userId: string;
      storageGeneration: number;
    },
    scope: string,
  ) {
    // Earlier Service Sessions used flat claims and had no protected keys.
    const { lock, ...address } = omit(subject.request, ['localAccountId']);
    const previousReference = await hashNodeValue({
      ...address,
      lock: {
        ...pick(lock, ['sessionName', 'actorName', 'actorVersion', 'models']),
        contracts: mapValues(lock.contracts, contract =>
          pick(contract, ['commandName', 'version']),
        ),
      },
    });
    return retirement.prepare(subject, scope, [
      { reference: previousReference },
    ]);
  },
  async reserve(
    request: IServiceNodeRequest,
    subject: { userId: string; revision: number; storageGeneration: number },
    key: string,
    claims: Readonly<Record<string, unknown>>,
  ) {
    return retirement.reserve(
      subject,
      await serviceReference(request),
      key,
      claims,
    );
  },
  check: discovery.check,
  history: discovery.history,
  resolveDatabase: discovery.resolveDatabase,
  async find(request: IServiceNodeRequest, revision: number) {
    return discovery.find(await serviceReference(request), revision);
  },
  async remember(
    request: IServiceNodeRequest,
    claims: Readonly<Record<string, unknown>>,
    revision: number,
    proof?: IDevelopmentHistory,
    storageGeneration = 0,
  ) {
    const definition = await makeServiceNodeDefinition(request, claims);
    const key = await sessionKey(definition.identity);
    await discovery.remember(
      await serviceReference(request),
      key,
      claims,
      request.localAccountId,
      revision,
      proof,
      tx => retirement.assertCurrent(tx, key, storageGeneration),
    );
  },
};
