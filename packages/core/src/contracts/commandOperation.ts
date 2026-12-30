import type { IAggregateDefinition } from '../aggregate/defineAggregate.ts';
import type { IInferCommandPayload } from '../models/types.ts';
import type { IServiceDefinition } from '../service/defineService.ts';

import type { IContinuationRelease } from './continuation.ts';
import type {
  IAggregateContractRelease,
  IServiceContractRelease,
} from './types.ts';

export type ICommandDestination =
  | Readonly<{
      aggregate: IAggregateDefinition;
      version: number;
      service?: never;
    }>
  | Readonly<{
      service: IServiceDefinition;
      version: number;
      aggregate?: never;
    }>;
export type ICommandOperation<
  DESTINATION extends ICommandDestination = ICommandDestination,
  CONTRACT extends IAggregateContractRelease | IServiceContractRelease =
    | IAggregateContractRelease
    | IServiceContractRelease,
  CONTINUATION extends IContinuationRelease | undefined =
    | IContinuationRelease
    | undefined,
> = Readonly<{
  operationName: 'command';
  destination: DESTINATION;
  contract: CONTRACT;
  payload: IInferCommandPayload<CONTRACT['payload']>;
  aggregateId: string | null;
  continuation?: NonNullable<CONTINUATION>;
}>;

export type ICommandOperationProps<
  DESTINATION extends ICommandDestination,
  CONTRACT extends IAggregateContractRelease | IServiceContractRelease,
> = Readonly<{ payload: IInferCommandPayload<CONTRACT['payload']> }> &
  (DESTINATION extends { readonly aggregate: IAggregateDefinition }
    ? Readonly<{ aggregateId: string }>
    : Readonly<{ aggregateId?: never }>);

export function continuationRef(
  continuation: IContinuationRelease | undefined,
) {
  return continuation === undefined
    ? {}
    : {
        continuation: {
          commandName: continuation.commandName,
          version: continuation.version,
        },
      };
}
