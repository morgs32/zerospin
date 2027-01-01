import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import type { IServiceNodeStream } from '@zerospin/core/Node/types';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import { makeZerospinError } from '@zerospin/error';

import {
  counterFinalization,
  installHandoffBarriers,
  installHostClock,
} from './aggregate-host.browser.ts';
import {
  installServiceRecoveryBackend,
  serviceHostDefinition,
  serviceHostWasmUrl,
} from './service-host.browser.ts';

installHandoffBarriers<IServiceNodeStream>(ServiceNode.prototype);
const scenario = new URL(import.meta.url).searchParams;
installHostClock(scenario, 4102444800000);
if (scenario.has('repair')) {
  // Fail once after the schema and binding checks, before reading a damaged producer.
  const readIdentity = ServiceNode.prototype.readConnectedRecoveryIdentity;
  ServiceNode.prototype.readConnectedRecoveryIdentity = async function () {
    ServiceNode.prototype.readConnectedRecoveryIdentity = readIdentity;
    throw makeZerospinError('node-metadata-missing');
  };
  const initialize = ServiceNode.prototype.initializeConnectedStorage;
  ServiceNode.prototype.initializeConnectedStorage = async function (...args) {
    ServiceNode.prototype.initializeConnectedStorage = initialize;
    await initialize.apply(this, args);
    throw makeZerospinError('node-metadata-missing');
  };
}

installServiceRecoveryBackend(
  counterFinalization(scenario),
  scenario.has('submissions'),
);

makeSharedWorker({
  sqliteWasmUrl: serviceHostWasmUrl,
  sessionDefinition: serviceHostDefinition,
});
