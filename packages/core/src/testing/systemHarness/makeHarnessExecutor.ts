import {
  encodeError,
  makeZerospinError,
  mapParseError,
  type IAnyError,
} from '@zerospin/error';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IActorAccess } from '../../actor/ActorAccessSchema.ts';
import {
  authorizeActor,
  requireUnexpired,
} from '../../actor/authorizeActor.ts';
import type { IAggregateApiRead } from '../../contracts/aggregateApiDependencies.ts';
import type { ICommandOutcome } from '../../contracts/CommandOutcomeSchema.ts';
import type {
  CommandSchema,
  RetainedAggregateCommandSchema,
  RetainedServiceCommandSchema,
} from '../../contracts/CommandSchema.ts';
import type {
  EncodedContinuationPayloadSchema,
  FailedContinuationPayloadSchema,
} from '../../contracts/ContinuationPayloadSchema.ts';
import { decodeAndAdaptPayload } from '../../contracts/decodeAndAdaptPayload/decodeAndAdaptPayload.ts';
import { DownAdapterRefused } from '../../contracts/DownAdapterRefused.ts';
import { encodePayload } from '../../contracts/encodePayload.ts';
import { encodeCommandRefusal } from '../../contracts/failureCodec.ts';
import { nextCommandUuidV7 } from '../../contracts/nextCommandUuidV7.ts';
import type {
  IAggregateCommand,
  IContractFailure,
  IEncodedCommand,
  IServiceCommand,
} from '../../contracts/types.ts';
import type { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';
import { validateIdentityPayload } from '../../identity/validateIdentityPayload.ts';
import type { ISystem } from '../../system/types.ts';

import {
  executeHarnessCommand,
  resolveHarnessPrincipal,
} from './executeHarnessCommand.ts';
import type {
  IHarnessOwnerStore,
  IHarnessStore,
  IQueuedHarnessWork,
} from './executionTypes.ts';
import type { makeHarnessStores } from './makeHarnessStores.ts';
import type { makeHarnessAgents } from './reconcileHarnessAgents.ts';
import type { ISystemHarnessCommand } from './types.ts';

type IEncodedHarnessCommand =
  | IEncodedCommand<IAggregateCommand>
  | IEncodedCommand<IServiceCommand>;
type IHarnessExecution = Readonly<{
  command:
    | typeof RetainedAggregateCommandSchema.Type
    | typeof RetainedServiceCommandSchema.Type;
  exit: Exit.Exit<unknown, IContractFailure>;
  outcome: ICommandOutcome;
}>;

const commandKey = (store: IHarnessStore, id: ISystemHarnessCommand['id']) =>
  JSON.stringify([store.chainAddress, store.release.version, id]);

/** Own command identity, local outcomes and completion after model commitment. */
export function makeHarnessExecutor(props: {
  system: ISystem;
  readAggregateApi: IAggregateApiRead;
  agents: Effect.Success<ReturnType<typeof makeHarnessAgents>>;
  stores: Effect.Success<ReturnType<typeof makeHarnessStores>>;
  queue: IQueuedHarnessWork[];
  countExecution: (invocation: string) => Effect.Effect<void, IAnyError>;
  provideReleaseLayer: ReturnType<typeof makeOwnerReleaseLayerProvider>;
}) {
  const {
    system,
    stores,
    queue,
    countExecution,
    readAggregateApi,
    agents,
    provideReleaseLayer,
  } = props;
  const cache = new Map<string, IHarnessExecution>();
  const lastUuidByChain = new Map<string, string>();
  const indexByChain = new Map<string, number>();
  // The same Chain orders every release, including commands that ended in refusal.
  const advanceChain = (store: IHarnessStore) => {
    const index = (indexByChain.get(store.chainAddress) ?? 0) + 1;
    indexByChain.set(store.chainAddress, index);
    return index;
  };
  const assignCommandId = (
    address:
      | { aggregateName: string; aggregateId: string }
      | { serviceName: string },
  ): `cmd_${string}` => {
    const aggregate = 'aggregateName' in address;
    const name = aggregate ? address.aggregateName : address.serviceName;
    const key = JSON.stringify(
      aggregate ? [name, address.aggregateId] : [name],
    );
    const uuid = nextCommandUuidV7(
      lastUuidByChain.get(key) ?? null,
      Date.now(),
    );
    lastUuidByChain.set(key, uuid);
    return `cmd_${name}_${uuid}`;
  };

  const executeAtStore = Effect.fn('systemHarness.execute')(function* (props: {
    store: IHarnessOwnerStore;
    command: ISystemHarnessCommand;
    encoded: IEncodedHarnessCommand;
    scheduled: boolean;
    principal: Effect.Success<ReturnType<typeof resolveHarnessPrincipal>>;
    access: Effect.Effect<IActorAccess, IAnyError> | undefined;
  }) {
    const { store, command, encoded, principal, access } = props;
    const { contract } = principal;
    const key = commandKey(store, command.id);
    const previous = cache.get(key);
    if (previous !== undefined && !isEqual(previous.command, encoded)) {
      return yield* makeZerospinError(
        'system-harness-command-identity-conflict',
      );
    }

    // The store pins one owner instance and release. Each Agent name has
    // one installed version there, verified by resolveHarnessPrincipal.
    if (previous === undefined && command.kind === 'agent') {
      const progress = store.agentProgress.get(command.agentName);
      // An interrupted flush still owns each position it enqueued.
      const reserved = command.pushIndex <= (progress?.enqueued ?? 0);
      if (
        command.pushIndex !== (progress?.admitted ?? 0) + 1 ||
        reserved !== props.scheduled
      ) {
        return yield* makeZerospinError(
          'system-harness-agent-producer-index-invalid',
        );
      }
    }

    yield* agents
      .initialize([store])
      .pipe(
        Effect.mapError(() =>
          makeZerospinError('system-harness-agent-initialization-failed'),
        ),
      );
    yield* agents.catchUp(store);
    if (previous !== undefined) {
      if (previous.outcome._tag === 'Success') {
        const value =
          contract.result === undefined
            ? undefined
            : yield* Schema.decodeUnknownEffect(contract.result)(
                previous.outcome.success,
              ).pipe(
                Effect.updateContext<never, never>(() => Context.empty()),
                mapParseError({
                  code: 'contract-result-decode-failed',
                  prefix: 'Invalid retained contract result',
                }),
              );
        return { ...previous, exit: Exit.succeed(value) };
      }
      return previous;
    }
    yield* countExecution(command.commandName);
    // Under the store permit, a denial finalizes this original without running
    // its program. An unavailable policy leaves no outcome and can be retried.
    const actorAccess = access && (yield* access);
    const denied =
      actorAccess?._tag === 'ActorAccessDenied'
        ? makeZerospinError('actor-access-denied')
        : undefined;
    const exit = denied
      ? Exit.fail(denied)
      : yield* provideReleaseLayer(
          store.release,
          Effect.exit(
            executeHarnessCommand({
              store,
              command,
              principal: { ...principal, actorAccess },
            }),
          ),
        );
    const finalizedAt = new Date(yield* Clock.currentTimeMillis);
    let outcome: ICommandOutcome;
    let resultExit: IHarnessExecution['exit'];
    if (Exit.isSuccess(exit)) {
      outcome = {
        _tag: 'Success',
        success: exit.value.encodedResult,
        finalizedAt,
      };
      resultExit = Exit.succeed(exit.value.value);
    } else if (denied) {
      outcome = {
        _tag: 'Failure',
        failure: yield* encodeError(denied),
        finalizedAt,
      };
      resultExit = exit;
    } else {
      if (command.kind === 'actor' && command.origin === 'selection') {
        return yield* Effect.failCause(exit.cause);
      }
      const failure = yield* encodeCommandRefusal({
        contract,
        cause: exit.cause,
      });
      outcome = { _tag: 'Failure', failure, finalizedAt };
      resultExit = Exit.failCause(exit.cause);
    }
    const execution: IHarnessExecution = {
      command: structuredClone(encoded),
      exit: resultExit,
      outcome: structuredClone(outcome),
    };
    cache.set(key, execution);
    const sourceIndex = advanceChain(store);
    if (Exit.isSuccess(exit)) {
      for (const work of exit.value.work) queue.push({ ...work, sourceIndex });
    }
    // A refusal also consumes the position. A later projection
    // failure must not allow another command to reuse that position.
    if (command.kind === 'agent') {
      store.agentProgress.set(command.agentName, {
        admitted: command.pushIndex,
        enqueued: store.agentProgress.get(command.agentName)?.enqueued ?? 0,
      });
    }
    agents.retainConfirmation(store);
    yield* agents.catchUp(store);
    return execution;
  });

  const execute = (
    inputCommand: ISystemHarnessCommand,
    source: 'original' | 'push' | 'continuation' | 'scheduled' = 'original',
  ) =>
    Effect.gen(function* () {
      const store = yield* stores.forCommand(inputCommand);
      const principal = yield* resolveHarnessPrincipal({
        store,
        command: inputCommand,
        system,
        framework: source === 'continuation',
      });
      const { actor, claims, contract } = principal;
      const encoded = {
        ...inputCommand,
        payload: yield* encodePayload(contract, {
          version: inputCommand.contractVersion,
          payload: inputCommand.payload,
        }),
      };
      const command = {
        ...encoded,
        payload: yield* decodeAndAdaptPayload(contract, {
          command: encoded,
        }).pipe(
          Effect.mapError(error =>
            error === DownAdapterRefused
              ? makeZerospinError('contract-down-adapter-refused')
              : error,
          ),
        ),
      };
      let access: Effect.Effect<IActorAccess, IAnyError> | undefined;
      if (actor?.authentication) {
        if (!claims) {
          return yield* makeZerospinError('command-claims-unsupported');
        }
        yield* validateIdentityPayload({
          actor,
          contract,
          claims,
          payload: command.payload,
          requireBindings:
            command.kind === 'actor' &&
            command.origin === 'session' &&
            actor.kind === 'aggregate',
        });
        const policy = {
          readAggregateApi,
          db: store.db,
          facts: claims,
          provideLayer: provideReleaseLayer,
        };
        const context = yield* Effect.context<unknown>();
        if (store.kind === 'aggregate' && actor.kind === 'aggregate') {
          access = authorizeActor({
            ...policy,
            release: store.release,
            actor,
            aggregateId: store.aggregateId,
          }).pipe(Effect.provide(context));
        } else if (store.kind === 'service' && actor.kind === 'service') {
          access = authorizeActor({
            ...policy,
            release: store.release,
            actor,
          }).pipe(Effect.provide(context));
        } else {
          return yield* makeZerospinError('contract-family-mismatch');
        }
        // A raw push still needs admission. An opened Session already checked
        // access before assigning pushIndex, and a retry has its own outcome.
        if (source === 'push' && !cache.has(commandKey(store, command.id))) {
          yield* requireUnexpired(claims);
          if ((yield* access)._tag === 'ActorAccessDenied') {
            return yield* makeZerospinError('session-access-revoked');
          }
          yield* requireUnexpired(claims);
        }
      }

      // The policy read can be interrupted. Keep the owner outcome and its
      // Agent confirmations together once execution starts.
      return yield* store.execution.withPermits(1)(
        Effect.uninterruptibleMask(restore =>
          executeAtStore({
            store,
            command,
            encoded,
            scheduled: source === 'scheduled',
            principal,
            access: access && restore(access),
          }),
        ),
      );
    });

  const decodeCommand = Effect.fn('systemHarness.decodeCommand')(function* (
    command: IEncodedHarnessCommand,
  ) {
    const store = yield* stores.forCommand(command);
    const entry = store.release.contracts[command.commandName];
    if (entry === undefined) {
      return yield* makeZerospinError('system-harness-contract-unregistered');
    }
    const contract = entry;
    if (contract.external !== undefined) {
      return yield* makeZerospinError('administrative-contract-unavailable');
    }
    const payload = yield* decodeAndAdaptPayload(contract, { command });
    return { ...command, payload };
  });

  const executeContinuation = Effect.fn('systemHarness.executeContinuation')(
    function* (
      store: IHarnessStore,
      continuation: (
        | typeof EncodedContinuationPayloadSchema.Type
        | typeof FailedContinuationPayloadSchema.Type
      ) &
        Extract<typeof CommandSchema.Type, { kind: 'continuation' }>,
    ) {
      const { payload, failure, ...common } = continuation;
      const { id, commandName } = common;
      const command =
        store.kind === 'aggregate'
          ? {
              ...common,
              aggregateId: store.aggregateId,
              aggregateName: store.release.name,
              aggregateVersion: store.release.version,
            }
          : {
              ...common,
              serviceName: store.release.name,
              serviceVersion: store.release.version,
            };
      if (payload !== null) {
        return yield* execute(
          yield* decodeCommand({ ...command, payload }),
          'continuation',
        );
      }

      // Failed payload mappers skip execute(), but the continuation
      // still needs a declared continuation before retaining its failure.
      const retained = { ...command, payload };
      const key = commandKey(store, id);
      const previous = cache.get(key);
      if (previous !== undefined) {
        if (!isEqual(previous.command, retained)) {
          return yield* makeZerospinError(
            'system-harness-command-identity-conflict',
          );
        }
        return previous;
      }
      yield* resolveHarnessPrincipal({
        store,
        command: retained,
        framework: true,
        system,
      });
      yield* countExecution(commandName);
      const execution: IHarnessExecution = {
        command: structuredClone(retained),
        exit: Exit.fail(makeZerospinError(failure)),
        outcome: {
          _tag: 'Failure',
          failure: structuredClone(failure),
          finalizedAt: new Date(yield* Clock.currentTimeMillis),
        },
      };
      cache.set(key, execution);
      advanceChain(store);
      return execution;
    },
  );

  return { assignCommandId, execute, decodeCommand, executeContinuation };
}

export type IHarnessExecutor = ReturnType<typeof makeHarnessExecutor>;
