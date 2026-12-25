import type { ISessionOpenProof } from '@zerospin/core/identity/SessionOpenProofSchema';
import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import type {
  IServiceNodeDefinition,
  IServiceNodeIdentity,
} from '@zerospin/core/ServiceNode/types';
import type { ISystemEnvironmentId } from '@zerospin/core/system/types';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import type { makeNodeAuthentication } from '../Node/makeNodeAuthentication.ts';
import type { IReadyActorSocket } from '../Node/openActorSocket.ts';

import type { IServiceNodeRequest } from './serviceNodeRequest.ts';

export type IVerifiedServiceAdmission = {
  developmentHistory?: IDevelopmentHistory | undefined;
  readySocket?: IReadyActorSocket;
  environment: ISystemEnvironmentId;
  ticket?: string;
  openProof?: ISessionOpenProof | undefined;
  admission: ICredentialsAdmission;
  identity: IServiceNodeIdentity;
};
export type IServiceNodeResolution = {
  request: IServiceNodeRequest;
  definition: IServiceNodeDefinition;
  revision: number;
} & (
  | { online: true; ticket: string; verified: IVerifiedServiceAdmission }
  | { online: false }
);
export type IServiceNodeAdmission = {
  admission: ICredentialsAdmission;
  renewal: { openProof: ISessionOpenProof | undefined };
};
export type IServiceNodeAuthentication = ReturnType<
  typeof makeNodeAuthentication<
    IServiceNodeAdmission,
    IVerifiedServiceAdmission
  >
>;
