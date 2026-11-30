import type {
  IAggregateContractRelease,
  IServiceContractRelease,
} from '../contracts/types.ts';
import type {
  IAnyQueryDbVersion,
  ISelection,
} from '../models/make/makeQueryDbVersion.ts';

import type { IAgentCommandRefs } from './makeAgentCommandRef.ts';
import type { IAgentWakeRule } from './makeAgentWake.ts';

/** The canonical authored data shared by registration and transactional execution. */
export type IAggregateAgentRelease<
  DB extends IAnyQueryDbVersion = IAnyQueryDbVersion,
  SELECTIONS extends Readonly<Record<string, ISelection>> = Readonly<
    Record<string, ISelection>
  >,
  CONTRACTS extends IAgentCommandRefs<IAggregateContractRelease> =
    IAgentCommandRefs<IAggregateContractRelease>,
> = Readonly<{
  aggregateName: string;
  aggregateVersion: number;
  agentName: string;
  agentVersion: number;
  db: DB;
  selections: SELECTIONS;
  contracts: CONTRACTS;
  wakeRules: Readonly<Record<string, IAgentWakeRule>>;
}>;

export type IServiceAgentRelease<
  DB extends IAnyQueryDbVersion = IAnyQueryDbVersion,
  SELECTIONS extends Readonly<Record<string, ISelection>> = Readonly<
    Record<string, ISelection>
  >,
  CONTRACTS extends IAgentCommandRefs<IServiceContractRelease> =
    IAgentCommandRefs<IServiceContractRelease>,
> = Readonly<{
  serviceName: string;
  serviceVersion: number;
  agentName: string;
  agentVersion: number;
  db: DB;
  selections: SELECTIONS;
  contracts: CONTRACTS;
  wakeRules: Readonly<Record<string, IAgentWakeRule>>;
}>;
