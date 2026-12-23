import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import type { IServiceNodeStream } from '@zerospin/core/Node/types';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';

import {
  counterFinalization,
  installHandoffBarriers,
} from './aggregate-host.browser.ts';
import {
  installServiceRecoveryBackend,
  serviceHostDefinition,
  serviceHostWasmUrl,
} from './service-host.browser.ts';

installHandoffBarriers<IServiceNodeStream>(ServiceNode.prototype);
const scenario = new URL(import.meta.url).searchParams;
installServiceRecoveryBackend(counterFinalization(scenario));

makeSharedWorker({
  sqliteWasmUrl: serviceHostWasmUrl,
  sessionDefinition: serviceHostDefinition,
});
