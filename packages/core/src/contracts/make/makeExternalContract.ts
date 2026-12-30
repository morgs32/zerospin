import '@zerospin/server-only';
import type { IContinuationRelease } from '../continuation.ts';
import {
  isAggregateExternalContractDefinition,
  type IAggregateExternalContractDefinition,
} from '../defineAggregateExternalContract.ts';
import { isServiceExternalContractDefinition } from '../defineServiceExternalContract.ts';
import type {
  IExternalContractDefinition,
  IExternalReleaseImplementation,
} from '../externalContract.ts';
import type { IServiceApiDependencies } from '../serviceApiDependencies.ts';
import type {
  IAggregateContractRelease,
  IContractRelease,
  IServiceContractRelease,
} from '../types.ts';

import { constructExternalContract } from './constructContractRelease.ts';

type IExternalRelease<
  DEFINITION,
  CONTRACT extends IContractRelease = IContractRelease,
> = DEFINITION extends IAggregateExternalContractDefinition
  ? IAggregateContractRelease<CONTRACT>
  : IServiceContractRelease<CONTRACT>;

/** Bind a portable external declaration to its request and its private continuation. */
export function makeExternalContract<
  const DEFINITION extends IExternalContractDefinition['definition'],
  const CONTINUATION extends
    | (IContinuationRelease &
        IExternalRelease<DEFINITION> & {
          readonly continues: NoInfer<DEFINITION>;
        })
    | undefined = undefined,
  SERVICES = never,
  const DEPENDENCIES extends IServiceApiDependencies = {},
>(
  props: { definition: DEFINITION } & IExternalReleaseImplementation<
    DEFINITION extends IAggregateExternalContractDefinition
      ? { aggregateId: string }
      : unknown,
    DEFINITION['payload'],
    DEFINITION['response'],
    CONTINUATION,
    SERVICES,
    DEPENDENCIES
  >,
): IExternalRelease<
  DEFINITION,
  Omit<
    IContractRelease<
      DEFINITION['commandName'],
      DEFINITION['payload'],
      DEFINITION['version']
    >,
    'external'
  > & {
    readonly continues?: never;
    readonly external: {
      readonly serviceApis?: DEPENDENCIES;
      readonly definition: DEFINITION;
      readonly response: DEFINITION['response'];
      readonly request: typeof props.request;
      readonly continuation?: NonNullable<CONTINUATION>;
    };
  }
>;
export function makeExternalContract({
  definition,
  ...implementation
}: Pick<
  IExternalContractDefinition,
  'definition' | 'serviceApis' | 'request' | 'continuation'
>): unknown {
  if (
    !isAggregateExternalContractDefinition(definition) &&
    !isServiceExternalContractDefinition(definition)
  ) {
    throw new Error(
      'External implementation requires its exact pure definition',
    );
  }
  return constructExternalContract(definition, implementation);
}
