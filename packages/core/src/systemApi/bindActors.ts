import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues, omit } from 'es-toolkit';

import type { IAnyActorRelease } from '../actor/types.ts';
import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import type { DirectServiceCommandSchema } from '../contracts/CommandSchema.ts';
import { makeCommandPayloadCodec } from '../contracts/makeCommandPayloadCodec.ts';
import { validateCurrentPayload } from '../contracts/validatePayload.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';
import { protectedKeys } from '../identity/makeIdentity.ts';
import type { IInferPayloadInput } from '../models/types.ts';
import type { ISessionPayload } from '../sessionExecution/bindSessionPayload.ts';
import type { IApiFailure } from '../utils/getApi/getApi.ts';

type IActor = IAnyActorRelease<'aggregate' | 'service'>;
type IActors = Readonly<Record<string, IActor>>;
type IExactInput<T> = keyof T extends never ? Record<string, never> : T;
type ICommands<ACTOR extends IActor> = {
  readonly [K in keyof ACTOR['contracts']]: (
    input: IExactInput<
      ACTOR['name'] extends 'system'
        ? IInferPayloadInput<ACTOR['contracts'][K]['payload']>
        : ISessionPayload<ACTOR['contracts'][K]['payload']>
    >,
  ) => Effect.Effect<ICommandOutcome, IApiFailure | IAnyError>;
};
type IFacts<ACTOR extends IActor> = Effect.Success<
  ReturnType<NonNullable<ACTOR['authentication']>['authenticate']>
>;
type IAssertedFacts<ACTOR extends IActor> = {
  identity: IExactInput<IFacts<ACTOR>['identity']>;
  claims: IExactInput<IFacts<ACTOR>['claims']>;
  expiresAt?: number;
};
export type ITrustedActors<ACTORS extends IActors> = {
  readonly [K in keyof ACTORS]: (
    ...args: K extends 'system' ? [] : [facts: IAssertedFacts<ACTORS[K]>]
  ) => ICommands<ACTORS[K]>;
};
type IWithoutAddress<C> = C extends unknown
  ? Omit<C, 'serviceName' | 'serviceVersion'>
  : never;
type ISubmit = (
  command: IWithoutAddress<typeof DirectServiceCommandSchema.Encoded>,
) => Effect.Effect<ICommandOutcome, IApiFailure | IAnyError>;

function authority(actor: IActor, args: unknown[]) {
  return Effect.gen(function* () {
    if (actor.name === 'system') {
      if (args.length) {
        return yield* makeZerospinError('system-actor-facts-forbidden');
      }
      return { origin: 'system' as const, actorName: 'system' as const };
    }
    const { authentication } = actor;
    if (!authentication || args.length !== 1) {
      return yield* makeZerospinError('actor-facts-invalid');
    }
    const claims = yield* Schema.encodeUnknownEffect(
      directActorFacts(authentication),
    )(args[0], { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'actor-facts-invalid',
        prefix: 'Invalid asserted Actor facts',
      }),
    );
    return { origin: 'direct' as const, actorName: actor.name, claims };
  });
}

/** Bind active grants locally. Capture each call's input once, even if its Effect runs twice. */
export function bindActors<ACTORS extends IActors>(
  actors: ACTORS,
  submit: ISubmit,
): ITrustedActors<ACTORS>;
export function bindActors(actors: IActors, submit: ISubmit): unknown {
  return mapValues(actors, actor => (...args: unknown[]) => {
    const asserted = Effect.runSyncExit(authority(actor, args));
    return mapValues(actor.contracts, contract => (input: unknown) => {
      const prepared = Effect.runSyncExit(
        Effect.gen(function* () {
          const principal = yield* asserted;
          const fields =
            principal.origin === 'direct'
              ? protectedKeys(contract.payload)
              : [];
          if (
            input === null ||
            typeof input !== 'object' ||
            Array.isArray(input)
          ) {
            return yield* makeZerospinError('validate-command-payload-failed');
          }
          if (fields.some(field => field in input)) {
            return yield* makeZerospinError('actor-protected-payload-field');
          }
          const shape = omit(contract.payload, fields);
          if (
            Object.keys(shape).length === 0 &&
            Object.keys(input).length > 0
          ) {
            return yield* makeZerospinError('validate-command-payload-failed');
          }
          const decoded = yield* validateCurrentPayload(
            {
              commandName: contract.commandName,
              version: contract.version,
              payload: shape,
            },
            input,
          );
          const payload = yield* Schema.encodeEffect(
            makeCommandPayloadCodec(shape),
          )(decoded, {
            onExcessProperty: 'error',
          }).pipe(
            mapParseError({
              code: 'encode-command-payload-failed',
              prefix: 'Invalid direct command payload',
            }),
          );
          return {
            ...principal,
            kind: 'actor' as const,
            actorVersion: actor.version,
            commandName: contract.commandName,
            contractVersion: contract.version,
            payload,
          };
        }),
      );
      return Effect.flatMap(prepared, submit).pipe(
        Effect.withSpan('SystemApi.' + actor.name + '.' + contract.commandName),
      );
    });
  });
}
