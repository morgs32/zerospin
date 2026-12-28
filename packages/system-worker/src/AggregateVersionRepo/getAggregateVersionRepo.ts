import type { IAggregateVersionRepo } from '../AggregateVersionRepo/types.js';
import {
  bindReleaseRepoNamespace,
  ownerWorker,
} from '../ownerOperations/bindReleaseRepoNamespace.js';

import { aggregateVersionRepoNameUtils } from './aggregateVersionRepoName.js';

/** Find the materialization in the exact release Worker or colocated namespace. */
export const getAggregateVersionRepo = bindReleaseRepoNamespace(
  aggregateVersionRepoNameUtils,
  'AGGREGATE_VERSION_REPO',
  (worker, key) =>
    ({
      awaitStartup: (...args) => worker.awaitAggregateStartup(key, ...args),
      executeAggregateQuery: (...args) =>
        worker.executeAggregateQuery(key, ...args),
      checkSessionAccess: (...args) =>
        worker.checkAggregateSessionAccess(key, ...args),
      authorizeAggregateSession: (...args) =>
        worker.authorizeAggregateSession(key, ...args),
      awaitEvaluatedCommand: (...args) =>
        worker.awaitAggregateEvaluatedCommand(key, ...args),
      readPage: (...args) => worker.readAggregatePage(key, ...args),
      inspectInvocation: (...args) =>
        worker.inspectAggregateInvocation(key, ...args),
      inspectPendingInvocations: (...args) =>
        worker.inspectPendingAggregateInvocations(key, ...args),
      enqueueInvocation: (...args) =>
        worker.enqueueAggregateInvocation(key, ...args),
      inspectPinnedReads: (...args) =>
        worker.inspectAggregatePinnedReads(key, ...args),
      replayCommands: (...args) => worker.replayAggregateCommands(key, ...args),
      subscribeSelection: props =>
        worker.subscribeAggregateSelection(key, props),
      catchupSelection: (...args) =>
        worker.catchupAggregateSelection(key, ...args),
      catchupCommands: (...args) =>
        worker.catchupAggregateCommands(key, ...args),
      getReleaseApiMethods: (...args) =>
        worker.getAggregateApiMethods(key, ...args),
      readReleaseApi: (...args) => worker.readAggregateApi(key, ...args),
      deliverCommands: (...args) =>
        worker.deliverAggregateCommands(key, ...args),
      preflightStorage: () => worker.preflightAggregateVersionRepo(key),
      getRepoTableRows: (...args) =>
        worker.getAggregateVersionRepoTableRows(key, ...args),
    }) satisfies Pick<
      IAggregateVersionRepo,
      | 'awaitStartup'
      | 'executeAggregateQuery'
      | 'checkSessionAccess'
      | 'authorizeAggregateSession'
      | 'awaitEvaluatedCommand'
      | 'readPage'
      | 'inspectInvocation'
      | 'inspectPendingInvocations'
      | 'enqueueInvocation'
      | 'inspectPinnedReads'
      | 'replayCommands'
      | 'subscribeSelection'
      | 'catchupSelection'
      | 'catchupCommands'
      | 'getReleaseApiMethods'
      | 'readReleaseApi'
      | 'deliverCommands'
      | 'preflightStorage'
      | 'getRepoTableRows'
    >,
  ownerWorker,
);
