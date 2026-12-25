import type { IFrameworkError, IScopedError } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { assertInheritedActorClaims } from '../identity/actorClaimsSchema.ts';
import type { IClaimsSchema } from '../identity/types.ts';
import type { IAnyModels, IInferCommandPayload } from '../models/types.ts';

import type { IFailureType } from './failures.ts';
import type { IContractReadDb } from './make/makeContractReadDb.ts';
import type {
  IAggregateSessionSubmissionInput,
  IAnyContracts,
  IDecodedAggregateCommand,
  IDecodedServiceCommand,
  IServiceSessionSubmissionInput,
} from './types.ts';

export type IOwnerGuards<
  CONTRACTS extends IAnyContracts,
  MODELS extends IAnyModels,
  CLAIMS,
  SCOPE extends IScopedError['scope'],
  REQUIREMENTS = never,
> = {
  readonly [K in keyof CONTRACTS]?: (props: {
    db: IContractReadDb<MODELS>;
    command: SCOPE extends 'aggregate'
      ? IDecodedAggregateCommand | IAggregateSessionSubmissionInput
      : IDecodedServiceCommand | IServiceSessionSubmissionInput;
    payload: IInferCommandPayload<CONTRACTS[K]['payload']>;
    claims: CLAIMS;
    failures: CONTRACTS[K]['failures'];
  }) => Effect.Effect<
    void,
    | IFrameworkError
    | Extract<
        IFailureType<CONTRACTS[K]['failures']>,
        { readonly scope: SCOPE }
      >,
    REQUIREMENTS
  >;
};

// The registry erases each owner's model, payload, and identity parameters.
export type IAnyOwnerGuard = (
  // oxlint-disable-next-line typescript/no-explicit-any -- owner callbacks are validated before registry erasure
  props: any,
) => Effect.Effect<void, IFrameworkError | IScopedError, unknown>;

export const OwnerGuardsSchema = Schema.Record(
  Schema.String,
  Schema.declare(
    (value: unknown): value is IAnyOwnerGuard => typeof value === 'function',
  ),
);

type IGuardActor = {
  readonly name: string;
  readonly contracts: IAnyContracts;
  readonly claimsSchema: IClaimsSchema;
};

/** Guards can still use every field, failure and claim they were authored against. */
export function assertInheritedGuardInputs(
  previous: IGuardActor,
  next: IGuardActor,
  guards: Readonly<Record<string, IAnyOwnerGuard | undefined>>,
  updated: Readonly<Record<string, IAnyOwnerGuard | undefined>>,
) {
  mapValues(guards, (guard, command) => {
    if (!guard || updated[command] !== guard) return;
    const before = previous.contracts[command];
    const after = next.contracts[command];
    const context = `Inherited guard ${previous.name}.${command}`;
    if (!before || !after) {
      throw new Error(`${context} requires its original grant`);
    }
    if (previous.claimsSchema !== next.claimsSchema) {
      assertInheritedActorClaims(previous.claimsSchema, next.claimsSchema);
    }
    if (before === after) return;
    mapValues(before.payload, (field, name) => {
      if (!isEqual(field, after.payload[name])) {
        throw new Error(
          `${context} requires its original payload field ${name}`,
        );
      }
    });
    mapValues(before.failures, (failure, name) => {
      if (failure !== after.failures[name]) {
        throw new Error(`${context} requires its original failure ${name}`);
      }
    });
  });
}
