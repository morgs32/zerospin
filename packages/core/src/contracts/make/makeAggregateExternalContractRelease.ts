import '@zerospin/server-only';
import type { Schema } from 'effect';

import {
  isAggregateExternalContractDefinition,
  type IAggregateExternalContractDefinition,
} from '../defineAggregateExternalContract.ts';
import type {
  IExternalContractDefinition,
  IExternalReleaseImplementation,
} from '../externalContract.ts';
import type { IServiceApiDependencies } from '../serviceApiDependencies.ts';
import type { IAggregateContractRelease, IContractRelease } from '../types.ts';

import {
  constructExternalContract,
  readConstructedContract,
  type IPayloadFieldDescriptor,
} from './constructContractRelease.ts';

/** Bind a portable external declaration to its request and ordinary continuations. */
export function makeAggregateExternalContractRelease<
  const NAME extends string,
  const VERSION extends number,
  PAYLOAD extends Record<string, IPayloadFieldDescriptor>,
  RESPONSE extends Schema.Codec<unknown, unknown>,
  const SUCCESS extends IAggregateContractRelease = IAggregateContractRelease,
  const FAILURE extends IAggregateContractRelease = IAggregateContractRelease,
  SERVICES = never,
  const DEPENDENCIES extends IServiceApiDependencies = {},
>(
  definition: IAggregateExternalContractDefinition<
    NAME,
    VERSION,
    PAYLOAD,
    RESPONSE
  >,
  implementation: IExternalReleaseImplementation<
    PAYLOAD,
    RESPONSE,
    SUCCESS,
    FAILURE,
    SERVICES,
    DEPENDENCIES
  >,
) {
  if (!isAggregateExternalContractDefinition(definition)) {
    throw new Error(
      'Aggregate external implementation requires its exact pure definition',
    );
  }

  const contract = constructExternalContract(definition, implementation);
  return readConstructedContract<
    IAggregateContractRelease<
      Omit<IContractRelease<NAME, Readonly<PAYLOAD>, VERSION>, 'external'> & {
        readonly external: Omit<
          IExternalContractDefinition,
          | 'serviceApis'
          | 'definition'
          | 'response'
          | 'request'
          | 'onSuccess'
          | 'onFailure'
        > & {
          readonly serviceApis?: DEPENDENCIES;
          readonly definition: typeof definition;
          readonly response: RESPONSE;
          readonly request: typeof implementation.request;
          readonly onSuccess: typeof implementation.onSuccess;
          readonly onFailure: typeof implementation.onFailure;
        };
      }
    >
  >(contract);
}
