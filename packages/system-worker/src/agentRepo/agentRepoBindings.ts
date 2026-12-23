import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';

import type { aggregateVersionChainNameUtils } from '../AggregateVersionChain/aggregateVersionChainName.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { AgentProjectionReceiver } from '../projection/AgentProjectionReceiver.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';
import type { serviceVersionChainNameUtils } from '../ServiceVersionChain/serviceVersionChainName.js';

import type { IExpectedAgentInstallation } from './agentRuntimeTypes.js';

type IAgentRepoRpc<SOURCE_KEY, COMMAND> = {
  preflightStorage(): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  getRepoTableRows(props: {
    tableName: string;
  }): Promise<
    IRpcEnvelope<
      IRepoTableData,
      IZerospinErrorJson<'repo-explorer-table-not-found'>
    >
  >;
  initialize(
    retryFailed?: boolean,
    expectedBinding?: IExpectedAgentInstallation,
    removedAgentVersion?: number,
  ): Promise<IRpcEnvelope<string | null, IZerospinErrorJson>>;
  agentFanoutSubscriber(
    sourceKey: SOURCE_KEY,
    agentVersion: number,
  ): AgentProjectionReceiver<COMMAND>;
};

export type IAggregateAgentRepoRpc = IAgentRepoRpc<
  Parameters<typeof aggregateVersionChainNameUtils.makeName>[0],
  IEvaluatedAggregateCommand
>;
export type IServiceAgentRepoRpc = IAgentRepoRpc<
  Parameters<typeof serviceVersionChainNameUtils.makeName>[0],
  IEvaluatedServiceCommand
>;
