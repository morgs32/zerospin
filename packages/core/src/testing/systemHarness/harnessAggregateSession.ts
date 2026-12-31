import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
  type IAnyError,
} from '@zerospin/error';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import {
  authorizeActor,
  requireUnexpired,
} from '../../actor/authorizeActor.ts';
import { encodeInitializationFacts } from '../../actor/resolveInitializationCommand.ts';
import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { validateAggregateSessionPayload } from '../../aggregateSession/prepareAggregateSessionCommand.ts';
import type { IAggregateSessionDefinition } from '../../aggregateSession/types.ts';
import type { IAggregateApiRead } from '../../contracts/aggregateApiDependencies.ts';
import type { ICommandOutcome } from '../../contracts/CommandOutcomeSchema.ts';
import { makeContractReadDb } from '../../contracts/make/makeContractReadDb.ts';
import type { IAggregateContracts, ICommand } from '../../contracts/types.ts';
import { validateActorContracts } from '../../declaration/validateActorContracts.ts';
import type { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';
import { runAuthoredCallback } from '../../execution/runAuthoredCallback.ts';
import { assertValidModels } from '../../models/assertValidModels.ts';
import { isSubscribed, resolveModels } from '../../models/selectionModels.ts';
import { MonotonicFactory } from '../../services/MonotonicFactory.ts';
import type { ISessionPayload } from '../../sessionExecution/bindSessionPayload.ts';
import type { ISystem } from '../../system/types.ts';
import { coreAbbreviations } from '../../utils/coreAbbreviations.ts';

import type { makeHarnessExecutor } from './makeHarnessExecutor.ts';
import type { makeHarnessStores } from './makeHarnessStores.ts';

type IHarnessExecutor = ReturnType<typeof makeHarnessExecutor>;
const admitted = Symbol('harness Aggregate session');

export interface IHarnessAggregateSession<
  CONTRACTS extends IAggregateContracts,
> {
  readonly [admitted]: {
    readonly actorCommandFields: {
      aggregateId: string;
      aggregateName: string;
      aggregateVersion: number;
      actorName: string;
      actorVersion: number;
      sessionName: string;
      sessionId: `sesn_${string}`;
      nodeId: string;
      claims: Readonly<Record<string, unknown>>;
    };
    readonly contracts: CONTRACTS;
    readonly access: Effect.Effect<boolean, IAnyError>;
    readonly executor: IHarnessExecutor;
    readonly context: Context.Context<unknown>;
    pushIndex: number;
  };
}

export type IOpenHarnessAggregateSessionProps<
  D extends IAggregateSessionDefinition,
> = {
  definition: D;
  aggregateId: string;
  claims: NoInfer<D['claimsSchema']['Type']> & {
    claims: Readonly<Record<string, unknown>>;
  };
};

function validateSessionCapabilities<D extends IAggregateSessionDefinition>(
  definition: D,
  release: IAnyAggregateRelease,
  actor: IAnyAggregateRelease['actors'][string],
) {
  return Effect.try({
    try: () => {
      const { models, contracts, actorName, sessionName } = definition;
      if (!actor.session || !actor.authentication || !actor.exposedModels) {
        throw makeZerospinError('actor-capability-mismatch');
      }
      const { exposedModels } = actor;
      mapValues(models, (model, name) => {
        const fromService = !Object.hasOwn(release.models, name);
        if (
          !Object.hasOwn(exposedModels, name) ||
          model !== exposedModels[name] ||
          isSubscribed(definition, name) !== fromService
        ) {
          throw makeZerospinError('actor-capability-mismatch');
        }
      });
      mapValues(contracts, (contract, name) => {
        if (
          !Object.hasOwn(actor.contracts, name) ||
          contract !== actor.contracts[name]
        ) {
          throw makeZerospinError('system-harness-command-forbidden');
        }
      });
      assertValidModels({
        models,
        serviceModels: definition.serviceModels,
        context: sessionName,
        projected: true,
      });
      validateActorContracts({
        actorName,
        contracts,
        exposedModels: models,
        selections: actor.selections,
        identityBindings: actor.identityBindings,
      });
      return Object.freeze({ ...contracts });
    },
    catch: error =>
      ensureZerospinError({ code: 'actor-capability-mismatch', error }),
  });
}

export const openHarnessAggregateSession = Effect.fn(
  'systemHarness.openAggregateSession',
)(function* <D extends IAggregateSessionDefinition>(
  props: IOpenHarnessAggregateSessionProps<D> & {
    system: ISystem;
    readAggregateApi: IAggregateApiRead;
    stores: Effect.Success<ReturnType<typeof makeHarnessStores>>;
    executor: IHarnessExecutor;
    provideReleaseLayer: ReturnType<typeof makeOwnerReleaseLayerProvider>;
  },
): Effect.fn.Return<
  IHarnessAggregateSession<D['contracts']>,
  IAnyError,
  unknown
> {
  const {
    definition,
    aggregateId,
    claims,
    executor,
    system,
    stores,
    provideReleaseLayer,
    readAggregateApi,
  } = props;
  const {
    aggregateName,
    aggregateVersion,
    actorName,
    actorVersion,
    sessionName,
  } = definition;
  const release =
    system.aggregates[aggregateName]?.releases?.[aggregateVersion];
  const actor = release?.actors[actorName];
  if (
    definition.systemName !== system.name ||
    !release ||
    !actor ||
    actor.name !== actorName ||
    !actor.authentication ||
    !actor.claimsSchema ||
    !definition.claimsSchema.fields.identity ||
    !actor.session ||
    actor.version !== actorVersion ||
    !sessionName
  ) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  const contracts = yield* validateSessionCapabilities(
    definition,
    release,
    actor,
  );
  const parseClaims = mapParseError({
    code: 'authorization-claims-invalid',
    prefix: 'Invalid Actor claims',
  });
  // The Session may encode a different local identity type. Validate its wire value
  // with the addressed Actor before either authorization check.
  const SessionFacts = Schema.Struct({
    ...actor.claimsSchema.fields,
    identity: definition.claimsSchema.fields.identity,
  });
  const encoded = yield* Schema.encodeUnknownEffect(SessionFacts)(claims, {
    onExcessProperty: 'error',
  }).pipe(parseClaims);
  const encodedClaims = structuredClone(encoded);
  const actorClaims = yield* Schema.decodeUnknownEffect(actor.claimsSchema)(
    encoded,
    { onExcessProperty: 'error' },
  ).pipe(parseClaims);
  if (actorClaims.aggregateId !== aggregateId) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }

  const owner = { aggregateName, aggregateVersion, aggregateId };
  const store = yield* stores.forAggregate(owner);
  const context = yield* Effect.context<unknown>();
  if (
    !actor.identityBindings ||
    !isEqual(
      pick(actor.identityBindings, Object.keys(contracts)),
      actorClaims.identityBindings,
    )
  ) {
    return yield* makeZerospinError('session-identity-binding-invalid');
  }
  const access = requireUnexpired(actorClaims).pipe(
    Effect.andThen(
      authorizeActor({
        release,
        actor,
        aggregateId,
        readAggregateApi,
        db: store.db,
        facts: actorClaims,
        provideLayer: provideReleaseLayer,
      }),
    ),
    Effect.tap(() => requireUnexpired(actorClaims)),
    Effect.map(result => result._tag === 'Authorized'),
    Effect.provide(context),
  );
  if (!(yield* access)) {
    return yield* makeZerospinError('session-access-revoked');
  }
  const { initialize } = actor.session;
  if (initialize) {
    const payload = yield* runAuthoredCallback({
      code: 'aggregate-initialization-failed',
      program: Effect.suspend(() =>
        initialize.payload({
          aggregateId,
          db: makeContractReadDb({
            db: store.db,
            models: actor.db.models,
            serviceModels: resolveModels(release).serviceModels,
          }),
          identity: actorClaims.identity,
          claims: actorClaims.claims,
        }),
      ),
    });
    if (payload !== undefined) {
      yield* requireUnexpired(actorClaims);
      const initializerClaims = yield* encodeInitializationFacts({
        actor,
        facts: actorClaims,
      });
      const execution = yield* executor.execute({
        ...owner,
        id: executor.assignCommandId(owner),
        origin: 'initialization',
        actorName,
        actorVersion,
        claims: initializerClaims,
        commandName: initialize.command.commandName,
        contractVersion: initialize.command.version,
        payload,
      });
      if (execution.outcome._tag === 'Failure') {
        return yield* makeZerospinError('aggregate-initialization-failed');
      }
    }
  }
  const nextId = yield* MonotonicFactory;
  const actorCommandFields = {
    ...owner,
    actorName,
    actorVersion,
    sessionName,
    claims: encodedClaims,
    nodeId: `${coreAbbreviations.node}_${yield* nextId()}`,
    sessionId: `${coreAbbreviations.session}_${yield* nextId()}` as const,
  };
  return {
    [admitted]: {
      actorCommandFields,
      access,
      contracts,
      context,
      executor,
      pushIndex: 0,
    },
  };
});

/** Resolve after the addressed Aggregate has committed this command's outcome. */
export function executeAggregateSessionCommand<
  CONTRACTS extends IAggregateContracts,
>(
  props: { session: IHarnessAggregateSession<CONTRACTS> } & {
    [NAME in keyof NoInfer<CONTRACTS> & string]: {
      contractName: NAME;
      payload: ISessionPayload<
        NonNullable<CONTRACTS[NAME]['__payloads']>[CONTRACTS[NAME]['version']]
      >;
    };
  }[keyof NoInfer<CONTRACTS> & string],
): Effect.Effect<ICommandOutcome, IAnyError> {
  const { session, contractName, payload } = props;
  const binding = session[admitted];
  return Effect.gen(function* () {
    const contract = binding.contracts[contractName];
    if (!Object.hasOwn(binding.contracts, contractName) || !contract) {
      return yield* makeZerospinError('system-harness-command-forbidden');
    }
    const decoded = yield* validateAggregateSessionPayload({
      contract,
      payload,
      encodedClaims: binding.actorCommandFields.claims,
    });
    if (!(yield* binding.access)) {
      return yield* makeZerospinError('session-access-revoked');
    }
    // Each harness Session owns a single Node and submits synchronously.
    const sessionIndex = ++binding.pushIndex;
    const execution = yield* binding.executor.execute({
      ...binding.actorCommandFields,
      id: binding.executor.assignCommandId(binding.actorCommandFields),
      origin: 'session',
      commandName: contractName,
      contractVersion: contract.version,
      sessionIndex,
      pushIndex: sessionIndex,
      payload: decoded,
    });
    return execution.outcome;
  }).pipe(Effect.provide(binding.context));
}
