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

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { authorizeIdentityActor } from '../../aggregateActor/authorizeIdentityActor.ts';
import { checkAggregateSessionAccess } from '../../aggregateActor/checkAggregateSessionAccess.ts';
import { resolveAggregateAuthorizationCommand } from '../../aggregateActor/resolveAggregateAuthorizationCommand.ts';
import { SessionAccessDenied } from '../../aggregateActor/SessionAccessDenied.ts';
import { validateAggregateSessionPayload } from '../../aggregateSession/prepareAggregateSessionCommand.ts';
import type { IAggregateSessionPayload } from '../../aggregateSession/sessionIdentityBindings.ts';
import type { IAggregateSessionDefinition } from '../../aggregateSession/types.ts';
import type { IAggregateApiRead } from '../../contracts/aggregateApiDependencies.ts';
import type { ICommandOutcome } from '../../contracts/CommandOutcomeSchema.ts';
import { makeContractReadDb } from '../../contracts/make/makeContractReadDb.ts';
import type { IAggregateContracts, ICommand } from '../../contracts/types.ts';
import { validateActorContracts } from '../../declaration/validateActorContracts.ts';
import type { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';
import { runAuthoredCallback } from '../../execution/runAuthoredCallback.ts';
import { assertValidModels } from '../../models/assertValidModels.ts';
import { MonotonicFactory } from '../../services/MonotonicFactory.ts';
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
      nodeId: string;
      claims: Readonly<Record<string, unknown>>;
    };
    readonly contracts: CONTRACTS;
    readonly access: ReturnType<typeof checkAggregateSessionAccess> | undefined;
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
  claims: NoInfer<D['claimsSchema']['Type']>;
};

function validateSessionCapabilities<D extends IAggregateSessionDefinition>(
  definition: D,
  release: IAnyAggregateRelease,
  actor: IAnyAggregateRelease['actors'][string],
) {
  return Effect.try({
    try: () => {
      const { models, contracts, actorName, sessionName } = definition;
      mapValues(models, (model, name) => {
        if (
          !Object.hasOwn(actor.exposedModels, name) ||
          model !== actor.exposedModels[name]
        ) {
          throw makeZerospinError('actor-capability-mismatch');
        }
      });
      mapValues(contracts, (contract, name) => {
        if (
          !Object.hasOwn(actor.contracts, name) ||
          contract !== actor.contracts[name] ||
          contract !== release.contracts[name]
        ) {
          throw makeZerospinError('system-harness-command-forbidden');
        }
      });
      assertValidModels({ models, context: sessionName, projected: true });
      validateActorContracts({
        actorName,
        contracts,
        exposedModels: models,
        claimsSchema: actor.authentication.identity
          ? actor.authentication.claimsSchema
          : definition.claimsSchema,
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
  const encoded = yield* Schema.encodeUnknownEffect(definition.claimsSchema)(
    claims,
    { onExcessProperty: 'error' },
  ).pipe(parseClaims);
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
  const db = makeContractReadDb({ db: store.db, models: release.models });
  const executeCommand = Effect.fn(
    'systemHarness.authorization.executeCommand',
  )(function* (command: Omit<ICommand, 'id'>) {
    const requested = yield* resolveAggregateAuthorizationCommand({
      aggregateRelease: release,
      requested: command,
    });
    const execution = yield* executor.execute({
      ...requested.command,
      ...owner,
      kind: 'system',
      id: executor.assignCommandId(owner),
    });
    return execution.outcome;
  });

  let access;
  if (actor.authentication.identity) {
    if (
      !actor.identityBindings ||
      !isEqual(
        pick(actor.identityBindings, Object.keys(contracts)),
        actorClaims.identityBindings,
      )
    ) {
      return yield* makeZerospinError('session-identity-binding-invalid');
    }
    access = authorizeIdentityActor({
      aggregateRelease: release,
      actor,
      aggregateId,
      sessionName,
      db: store.db,
      facts: actorClaims,
      provideLayer: provideReleaseLayer,
    }).pipe(Effect.provide(context));
  } else {
    yield* provideReleaseLayer(
      release,
      runAuthoredCallback({
        code: 'aggregate-authorization-failed',
        program: Effect.suspend(() =>
          actor.authorize({
            aggregateId,
            sessionName,
            claims: actorClaims,
            db,
            executeCommand,
          }),
        ),
      }).pipe(
        Effect.mapError(error =>
          error instanceof SessionAccessDenied
            ? makeZerospinError('session-access-revoked')
            : error,
        ),
      ),
    );
    if (actor.sessionAccess) {
      if (typeof actorClaims.userId !== 'string') {
        return yield* makeZerospinError('authorization-claims-invalid');
      }
      access = checkAggregateSessionAccess({
        sessionAccess: actor.sessionAccess,
        userId: actorClaims.userId,
        aggregateId,
        db,
        readAggregateApi,
      });
    }
  }
  if (access && !(yield* access)) {
    return yield* makeZerospinError('session-access-revoked');
  }
  const { initialize } = actor;
  if (initialize) {
    yield* runAuthoredCallback({
      code: 'aggregate-initialization-failed',
      program: Effect.suspend(() =>
        initialize({
          aggregateId,
          sessionName,
          db,
          executeCommand,
          identity: actorClaims.identity,
          claims: actorClaims.claims,
        }),
      ),
    });
  }
  const nextNodeId = yield* MonotonicFactory;
  const actorCommandFields = {
    ...owner,
    actorName,
    actorVersion,
    sessionName,
    claims: encodedClaims,
    nodeId: `${coreAbbreviations.node}_${yield* nextNodeId()}`,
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
      payload: IAggregateSessionPayload<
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
    const { access } = binding;
    if (access && !(yield* access)) {
      return yield* makeZerospinError('session-access-revoked');
    }
    const execution = yield* binding.executor.execute({
      ...binding.actorCommandFields,
      id: binding.executor.assignCommandId(binding.actorCommandFields),
      kind: 'actor',
      commandName: contractName,
      contractVersion: contract.version,
      pushIndex: ++binding.pushIndex,
      payload: decoded,
    });
    return execution.outcome;
  }).pipe(Effect.provide(binding.context));
}
