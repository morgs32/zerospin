import type {
  IAggregateNodeDefinition,
  IAggregateNodeIdentity,
} from '@zerospin/core/AggregateNode/types';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import type { ISystemEnvironmentId } from '@zerospin/core/system/types';

import type { makeNodeAuthentication } from '../Node/makeNodeAuthentication.ts';
import type { IReadyActorSocket } from '../Node/openActorSocket.ts';

import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';

/** Internal proof produced by this attachment's SharedWorker discovery. */
export type IAggregateNodeResolution = {
  request: IAggregateNodeRequest;
  definition: IAggregateNodeDefinition;
  revision: number;
} & (
  | { online: true; ticket: string; verified: IVerifiedAggregateAdmission }
  | { online: false }
);

export type IVerifiedAggregateAdmission = {
  developmentHistory?: IDevelopmentHistory | undefined;
  readySocket?: IReadyActorSocket;
  environment: ISystemEnvironmentId;
  ticket?: string;
  admission: IAggregateAuthenticationRequest;
  identity: IAggregateNodeIdentity;
};
export type IAggregateNodeAuthentication = ReturnType<
  typeof makeNodeAuthentication<
    IAggregateAuthenticationRequest,
    IVerifiedAggregateAdmission
  >
>;
