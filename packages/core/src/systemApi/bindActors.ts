import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues, omit, pick } from 'es-toolkit';

import type { IAnyActorRelease } from '../actor/types.ts';
import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import {
  ActorFactsSchema,
  type CredentialAggregateCommandSchema,
  type DirectServiceCommandSchema,
} from '../contracts/CommandSchema.ts';
import { makeCommandPayloadCodec } from '../contracts/makeCommandPayloadCodec.ts';
import { validateCurrentPayload } from '../contracts/validatePayload.ts';
import { directActorFacts } from '../identity/actorClaimsSchema.ts';
import { protectedKeys } from '../identity/makeIdentity.ts';
import { isSelectionCommand } from '../models/selectionInput.ts';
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
type IInvocableActorNames<ACTORS extends IActors> = {
  [K in keyof ACTORS]: K extends 'system'
    ? K
    : ACTORS[K] extends { readonly authentication: unknown }
      ? K
      : never;
}[keyof ACTORS];
export type ITrustedActors<ACTORS extends IActors> = {
  readonly [K in IInvocableActorNames<ACTORS>]: (
    ...args: K extends 'system' ? [] : [facts: IAssertedFacts<ACTORS[K]>]
  ) => ICommands<ACTORS[K]>;
};
type IWithoutAddress<C> = C extends unknown
  ? Omit<C, 'serviceName' | 'serviceVersion'>
  : never;
export type ICredentialActors<ACTORS extends IActors> = {
  readonly [K in Exclude<IInvocableActorNames<ACTORS>, 'system'>]: (props: {
    credentials: NonNullable<
      ACTORS[K]['authentication']
    >['credentialsSchema']['Type'];
    identity?: never;
    claims?: never;
    expiresAt?: never;
  }) => ICommands<ACTORS[K]>;
};

type ICredentialCommand = Omit<
  typeof CredentialAggregateCommandSchema.Encoded,
  'aggregateName' | 'aggregateVersion' | 'aggregateId'
>;
type ISubmitCredentials = (
  command: ICredentialCommand,
) => Effect.Effect<ICommandOutcome, IApiFailure | IAnyError>;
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
    if (!Schema.is(ActorFactsSchema)(claims)) {
      return yield* makeZerospinError('actor-facts-invalid');
    }
    return { origin: 'direct' as const, actorName: actor.name, claims };
  });
}

export function bindActors<ACTORS extends IActors>(
  actors: ACTORS,
  submit: ISubmit,
): ITrustedActors<ACTORS>;
export function bindActors(actors: IActors, submit: ISubmit): unknown {
  return mapValues(
    pick(
      actors,
      Object.keys(actors).filter(
        name => name === 'system' || actors[name]?.authentication,
      ),
    ),
    actor =>
      (...args: unknown[]) =>
        bindCommands(actor, authority(actor, args), submit, 'SystemApi'),
  );
}

export function bindCredentialActors<ACTORS extends IActors>(
  actors: ACTORS,
  submit: ISubmitCredentials,
): ICredentialActors<ACTORS>;
export function bindCredentialActors(
  actors: IActors,
  submit: ISubmitCredentials,
): unknown {
  return mapValues(
    pick(
      actors,
      Object.keys(actors).filter(name => actors[name]?.authentication),
    ),
    actor =>
      (...args: unknown[]) => {
        const binding = Effect.gen(function* () {
          const { authentication } = actor;
          if (!authentication || args.length !== 1) {
            return yield* makeZerospinError(
              'authentication-credentials-invalid',
            );
          }
          // Parse diagnostics can contain the submitted secret. Retain only the encoded value.
          const encoded = Schema.encodeUnknownOption(
            Schema.Struct({ credentials: authentication.credentialsSchema }),
          )(args[0], { onExcessProperty: 'error' });
          if (encoded._tag === 'None') {
            return yield* makeZerospinError(
              'authentication-credentials-invalid',
            );
          }
          return {
            actorName: actor.name,
            credentials: encoded.value.credentials,
          };
        });
        return bindCommands(actor, binding, submit, 'ActorApi');
      },
  );
}

/** Bind active grants locally. Capture each call's input once, even if its Effect runs twice. */
function bindCommands<A>(
  actor: IActor,
  binding: Effect.Effect<A, IAnyError>,
  submit: (
    command: A & Omit<ICredentialCommand, 'actorName' | 'credentials'>,
  ) => Effect.Effect<ICommandOutcome, IApiFailure | IAnyError>,
  apiName: 'SystemApi' | 'ActorApi',
) {
  const bindingExit = Effect.runSyncExit(binding);
  const grants =
    actor.name === 'system'
      ? pick(
          actor.contracts,
          Object.keys(actor.contracts).filter(
            name => !isSelectionCommand(name),
          ),
        )
      : actor.contracts;
  return mapValues(grants, contract => (input: unknown) => {
    const prepared = Effect.runSyncExit(
      Effect.gen(function* () {
        const actorInput = yield* bindingExit;
        const fields =
          actor.name !== 'system' ? protectedKeys(contract.payload) : [];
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
        if (Object.keys(shape).length === 0 && Object.keys(input).length > 0) {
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
          ...actorInput,
          kind: 'actor' as const,
          actorVersion: actor.version,
          commandName: contract.commandName,
          contractVersion: contract.version,
          payload,
        };
      }),
    );
    return Effect.flatMap(prepared, submit).pipe(
      Effect.withSpan(apiName + '.' + actor.name + '.' + contract.commandName),
    );
  });
}
