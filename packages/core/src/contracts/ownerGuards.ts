import type { IFrameworkError, IScopedError } from '@zerospin/error';
import type { IInferDecodedRow } from '@zerospin/shapes';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import type { IAccessSchema, IAddress } from '../actor/types.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { IAnyModels, IInferCommandPayload } from '../models/types.ts';

import type { IFailureType } from './failures.ts';
import type { IContractReadDb } from './make/makeContractReadDb.ts';
import type { IAnyContracts } from './types.ts';

export type IOwnerGuards<
  CONTRACTS extends IAnyContracts,
  MODELS extends IAnyModels,
  CLAIMS,
  K extends 'aggregate' | 'service',
  NAME extends string,
  IDENTITY extends IIdentityShape,
  ACCESS,
> = {
  readonly [COMMAND in keyof CONTRACTS]?: (
    props: IAddress<K> & {
      db: IContractReadDb<MODELS>;
      payload: IInferCommandPayload<CONTRACTS[COMMAND]['payload']>;
      failures: CONTRACTS[COMMAND]['failures'];
    } & (NAME extends 'system'
        ? {}
        : {
            identity: IInferDecodedRow<IDENTITY>;
            claims: CLAIMS;
          } & (ACCESS extends void
            ? {}
            : {
                access: {
                  readonly [F in keyof ACCESS]: Effect.Effect<ACCESS[F]>;
                };
              })),
  ) => Effect.Effect<
    void,
    | IFrameworkError
    | Extract<
        IFailureType<CONTRACTS[COMMAND]['failures']>,
        { readonly scope: K extends 'aggregate' ? 'aggregate' : 'actor' }
      >,
    unknown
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
  readonly accessSchema?: IAccessSchema | undefined;
  readonly contracts: IAnyContracts;
  readonly deprecated: { contracts: IAnyContracts };
};

/** Guards can still use every access field, payload field and failure they were authored against. */
export function assertInheritedGuardInputs(
  previous: IGuardActor,
  next: IGuardActor,
  guards: Readonly<Record<string, IAnyOwnerGuard | undefined>>,
  updated: Readonly<Record<string, IAnyOwnerGuard | undefined>>,
) {
  mapValues(guards, (guard, command) => {
    if (!guard || updated[command] !== guard) return;
    const before =
      previous.contracts[command] ?? previous.deprecated.contracts[command];
    const after = next.contracts[command] ?? next.deprecated.contracts[command];
    const context = `Inherited guard ${previous.name}.${command}`;
    if (!before || !after) {
      throw new Error(`${context} requires its original grant`);
    }
    if (previous.accessSchema && previous.accessSchema !== next.accessSchema) {
      mapValues(previous.accessSchema.fields, (field, name) => {
        const replacement = next.accessSchema?.fields[name];
        const before = Schema.toType(field).ast;
        const after = replacement && Schema.toType(replacement).ast;
        // Checks can narrow a primitive without changing what a guard reads.
        const samePrimitive =
          before._tag === after?._tag &&
          (before._tag === 'String' ||
            before._tag === 'Number' ||
            before._tag === 'Boolean');
        if (!samePrimitive && !isEqual(before, after)) {
          throw new Error(
            `${context} requires its original access field ${name}`,
          );
        }
      });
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
