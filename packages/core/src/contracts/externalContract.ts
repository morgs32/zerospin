import type { IAnyError } from '@zerospin/error';
import type { IShape } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';
import { mapValues } from 'es-toolkit';

import { isPrivateSubscriptionCommandName } from '../models/selectionInput.ts';
import type { IInferCommandPayload } from '../models/types.ts';

import type { IContinuationRelease } from './continuation.ts';
import type { IAggregateExternalContractDefinition } from './defineAggregateExternalContract.ts';
import type { IServiceExternalContractDefinition } from './defineServiceExternalContract.ts';
import type {
  ICheckedServiceApiMethods,
  ISelectedServiceApis,
  IServiceApiDependencies,
} from './serviceApiDependencies.ts';
import type { IContractRelease } from './types.ts';

export type IExternalReleaseImplementation<
  CONTEXT,
  P extends IShape,
  X extends Schema.Codec<unknown, unknown>,
  CONTINUATION extends IContinuationRelease | undefined,
  SERVICES,
  DEPENDENCIES extends IServiceApiDependencies = {},
> = Readonly<{
  serviceApis?: DEPENDENCIES & ICheckedServiceApiMethods<NoInfer<DEPENDENCIES>>;
  request: (
    input: {
      payload: IInferCommandPayload<P>;
      serviceApis: ISelectedServiceApis<DEPENDENCIES>;
    } & CONTEXT,
  ) => Effect.Effect<X['Type'], IAnyError, SERVICES>;
  continuation?: CONTINUATION;
}>;

/** Backend definition metadata; public session construction excludes these contracts. */
export interface IExternalContractDefinition<SERVICES = unknown> {
  readonly definition:
    | IAggregateExternalContractDefinition
    | IServiceExternalContractDefinition;
  readonly serviceApis?: IServiceApiDependencies;
  readonly response: Schema.Codec<unknown, unknown>;
  readonly request: {
    bivarianceHack(props: {
      payload: unknown;
      serviceApis: unknown;
    }): Effect.Effect<unknown, IAnyError, SERVICES>;
  }['bivarianceHack'];
  readonly continuation?: IContinuationRelease;
}

/** Selected principal grants retain exact ordinary contracts; invalid entries never disappear. */
export function assertOrdinaryContracts(
  contracts: Readonly<
    Record<
      string,
      Pick<
        IContractRelease,
        'commandName' | 'external' | 'agentResource' | 'continues'
      >
    >
  >,
  context: string,
): void {
  mapValues(contracts, (contract, name) => {
    if (
      name !== contract.commandName ||
      isPrivateSubscriptionCommandName(name) ||
      contract.continues !== undefined ||
      contract.external !== undefined ||
      contract.agentResource !== undefined
    ) {
      throw new Error(
        `${context} contract ${name} must be an exact ordinary contract`,
      );
    }
  });
}
export type IInferExternalPayload<C extends IContractRelease> = C extends {
  readonly external: IExternalContractDefinition;
}
  ? IInferCommandPayload<C['payload']>
  : never;
