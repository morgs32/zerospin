import type { IAnyError } from '@zerospin/error';
import type { IShape } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';
import { mapValues } from 'es-toolkit';

import type { IInferCommandPayload } from '../models/types.ts';

import type { IAggregateExternalContractDefinition } from './defineAggregateExternalContract.ts';
import type { IServiceExternalContractDefinition } from './defineServiceExternalContract.ts';
import type { IExternalRequestFailure } from './ExternalOutcomeSchema.ts';
import type {
  ICheckedServiceApiMethods,
  ISelectedServiceApis,
  IServiceApiDependencies,
} from './serviceApiDependencies.ts';
import type { IContractRelease } from './types.ts';

/** An ordinary continuation and the payload authored for that contract. */
export type IExternalContinuation<
  CONTRACT extends IContractRelease = IContractRelease,
  INPUT = { payload: unknown },
> = Readonly<{
  contract: CONTRACT & {
    readonly external?: undefined;
    readonly agentResource?: never;
  };
  payload: {
    bivarianceHack(
      input: INPUT,
    ): keyof CONTRACT['payload'] extends never
      ? Record<string, never>
      : IInferCommandPayload<NoInfer<CONTRACT['payload']>>;
  }['bivarianceHack'];
}>;

export type IExternalReleaseImplementation<
  CONTEXT,
  P extends IShape,
  X extends Schema.Codec<unknown, unknown>,
  SUCCESS extends IContractRelease,
  FAILURE extends IContractRelease,
  SERVICES,
  DEPENDENCIES extends IServiceApiDependencies = {},
> = Readonly<{
  serviceApis?: DEPENDENCIES & ICheckedServiceApiMethods<NoInfer<DEPENDENCIES>>;
  request: {
    bivarianceHack(
      input: {
        payload: IInferCommandPayload<P>;
        serviceApis: ISelectedServiceApis<DEPENDENCIES>;
      } & CONTEXT,
    ): Effect.Effect<X['Type'], IAnyError, SERVICES>;
  }['bivarianceHack'];
  onSuccess: IExternalContinuation<
    SUCCESS,
    { payload: IInferCommandPayload<P>; response: X['Type'] }
  >;
  onFailure: IExternalContinuation<
    FAILURE,
    { payload: IInferCommandPayload<P>; failure: IExternalRequestFailure }
  >;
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
  readonly onSuccess: IExternalContinuation<
    IContractRelease,
    { payload: unknown; response: unknown }
  >;
  readonly onFailure: IExternalContinuation<
    IContractRelease,
    { payload: unknown; failure: IExternalRequestFailure }
  >;
}

/** Selected principal grants retain exact ordinary contracts; invalid entries never disappear. */
export function assertOrdinaryContracts(
  contracts: Readonly<
    Record<
      string,
      Pick<IContractRelease, 'commandName' | 'external' | 'agentResource'>
    >
  >,
  context: string,
): void {
  mapValues(contracts, (contract, name) => {
    if (
      name !== contract.commandName ||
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
