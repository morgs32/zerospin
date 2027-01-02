import {
  bindReleaseRepoNamespace,
  serviceWorker,
} from '../ownerOperations/bindReleaseRepoNamespace.js';
import type { IServiceVersionRepo } from '../ServiceVersionRepo/types.js';

import { serviceVersionRepoNameUtils } from './serviceVersionRepoName.js';

/** Find the materialization in the exact release Worker or colocated namespace. */
export const getServiceVersionRepo = bindReleaseRepoNamespace(
  serviceVersionRepoNameUtils,
  'SERVICE_VERSION_REPO',
  (worker, key) =>
    ({
      activateScheduling: actors =>
        worker.activateServiceScheduling(key, actors),
      awaitStartup: (...args) => worker.awaitServiceStartup(key, ...args),
      executeServiceQuery: (...args) =>
        worker.executeServiceQuery(key, ...args),
      checkSessionAccess: (...args) =>
        worker.checkServiceSessionAccess(key, ...args),
      authorizeServiceSession: (...args) =>
        worker.authorizeServiceSession(key, ...args),
      readEvaluatedCommand: (...args) =>
        worker.readServiceEvaluatedCommand(key, ...args),
      readStatelessActorSnapshot: (...args) =>
        worker.readServiceStatelessActorSnapshot(key, ...args),
      readPage: (...args) => worker.readServicePage(key, ...args),
      inspectInvocation: (...args) =>
        worker.inspectServiceInvocation(key, ...args),
      inspectPendingInvocations: (...args) =>
        worker.inspectPendingServiceInvocations(key, ...args),
      enqueueInvocation: (...args) =>
        worker.enqueueServiceInvocation(key, ...args),
      inspectPinnedReads: (...args) =>
        worker.inspectServicePinnedReads(key, ...args),
      replayCommands: (...args) => worker.replayServiceCommands(key, ...args),
      subscribeSelection: props => worker.subscribeServiceSelection(key, props),
      stopSelection: props => worker.stopServiceSelection(key, props),
      catchupSelection: (...args) =>
        worker.catchupServiceSelection(key, ...args),
      catchupCommands: (...args) => worker.catchupServiceCommands(key, ...args),
      readReleaseApi: (...args) => worker.readServiceApi(key, ...args),
      readActorResource: (...args) =>
        worker.readServiceActorResource(key, ...args),
      preflightStorage: () => worker.preflightServiceVersionRepo(key),
      getRepoTableRows: (...args) =>
        worker.getServiceVersionRepoTableRows(key, ...args),
    }) satisfies Pick<
      IServiceVersionRepo,
      | 'activateScheduling'
      | 'awaitStartup'
      | 'executeServiceQuery'
      | 'checkSessionAccess'
      | 'authorizeServiceSession'
      | 'readEvaluatedCommand'
      | 'readStatelessActorSnapshot'
      | 'readPage'
      | 'inspectInvocation'
      | 'inspectPendingInvocations'
      | 'enqueueInvocation'
      | 'inspectPinnedReads'
      | 'replayCommands'
      | 'subscribeSelection'
      | 'stopSelection'
      | 'catchupSelection'
      | 'catchupCommands'
      | 'readReleaseApi'
      | 'readActorResource'
      | 'preflightStorage'
      | 'getRepoTableRows'
    >,
  serviceWorker,
);
