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
import {
  buildCommandContinuation,
  type ICommandSettlement,
} from '../../contracts/buildCommandContinuation.ts';
import type { ICommandOutcome } from '../../contracts/CommandOutcomeSchema.ts';
import type {
  EncodedAggregateCommandSchema,
  EncodedServiceCommandSchema,
} from '../../contracts/CommandSchema.ts';
import { decodeAndAdaptPayload } from '../../contracts/decodeAndAdaptPayload/decodeAndAdaptPayload.ts';
import { DownAdapterRefused } from '../../contracts/DownAdapterRefused.ts';
import { encodePayload } from '../../contracts/encodePayload.ts';
import { buildExternalContinuation } from '../../contracts/externalExecution/buildExternalContinuation.ts';
import type { IExternalOutcome } from '../../contracts/ExternalOutcomeSchema.ts';
import { encodeCommandRefusal } from '../../contracts/failureCodec.ts';
import { nextCommandUuidV7 } from '../../contracts/nextCommandUuidV7.ts';
import type { IRecordedCommand } from '../../contracts/RecordedCommandSchema.ts';
import {
  supportsAggregateInput,
  supportsServiceInput,
} from '../../contracts/selectionCommand.ts';
import type { IServiceApiRead } from '../../contracts/serviceApiDependencies.ts';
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
  IHarnessContinuation,
  IHarnessOwnerStore,
  IHarnessStore,
  IQueuedHarnessWork,
} from './executionTypes.ts';
import { harnessAddress } from './harnessAddress.ts';
import type { makeHarnessStores } from './makeHarnessStores.ts';
import type { makeHarnessAgents } from './reconcileHarnessAgents.ts';
import { runHarnessExternal } from './runHarnessExternal.ts';
import type { ISystemHarnessCommand } from './types.ts';

type IEncodedHarnessCommand =
  | IEncodedCommand<IAggregateCommand>
  | IEncodedCommand<IServiceCommand>;
type IHarnessExecution = Readonly<{
  command:
    | typeof EncodedAggregateCommandSchema.Type
    | typeof EncodedServiceCommandSchema.Type;
  exit: Exit.Exit<unknown, IContractFailure>;
  outcome: ICommandOutcome;
}>;
type IHarnessSettlement = {
  readonly input: IRecordedCommand | typeof Schema.Json.Type;
  destinationId?: ISystemHarnessCommand['id'];
  observation?: IExternalOutcome;
  continuation?: IHarnessContinuation;
};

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
  // Only committed operations can own a settlement. Queue entries describe
  // the work, but a caller holding one cannot supply its execution authority.
  const settlements = new WeakMap<IQueuedHarnessWork, IHarnessSettlement>();
  const pendingContinuation = (work: IQueuedHarnessWork) =>
    structuredClone(settlements.get(work)?.continuation);
  const lookupExecution = (
    store: IHarnessStore,
    command: IEncodedHarnessCommand,
  ) => {
    const previous = cache.get(commandKey(store, command.id));
    if (previous !== undefined && !isEqual(previous.command, command)) {
      return makeZerospinError('system-harness-command-identity-conflict');
    }
    return Effect.succeed(previous);
  };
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
    const previous = yield* lookupExecution(store, encoded);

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
      if (command.kind === 'system' && command.origin === 'selection') {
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
      for (const work of exit.value.work) {
        const queued = { ...work, sourceIndex };
        if (queued.kind !== 'selection') {
          // Snapshot the recorded operation without cloning the live owner store.
          const input =
            queued.kind === 'command' ? queued.command : queued.payload;
          if (queued.kind === 'external') {
            Object.freeze(queued.externalOrigin);
          }
          Object.freeze(queued);
          settlements.set(queued, { input: structuredClone(input) });
        }
        queue.push(queued);
      }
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
    source: 'original' | 'push' | 'scheduled' | 'selection' = 'original',
  ) =>
    Effect.gen(function* () {
      const store = yield* stores.forCommand(inputCommand);
      const principal = yield* resolveHarnessPrincipal({
        store,
        command: inputCommand,
        system,
        framework: source === 'selection',
      });
      const { contract } = principal;
      const encoded = {
        ...inputCommand,
        payload: yield* encodePayload(contract, {
          version: inputCommand.contractVersion,
          payload: inputCommand.payload,
        }),
      };
      return yield* executeResolved({ store, encoded, source, principal });
    });

  const executeResolved = Effect.fn('systemHarness.executeResolved')(
    function* (props: {
      store: IHarnessOwnerStore;
      encoded: IEncodedHarnessCommand;
      source: 'original' | 'push' | 'scheduled' | 'selection';
      principal: Effect.Success<ReturnType<typeof resolveHarnessPrincipal>>;
    }) {
      const { store, encoded, source, principal } = props;
      const { actor, claims, contract } = principal;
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
      if (command.kind === 'system' && command.origin === 'selection') {
        const supported =
          store.kind === 'aggregate' && 'aggregateId' in command
            ? supportsAggregateInput(store.release, command, command.payload)
            : store.kind === 'service' &&
              'serviceName' in command &&
              supportsServiceInput(store.release, command, command.payload);
        if (!supported) {
          return yield* makeZerospinError('system-harness-command-forbidden');
        }
      }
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
    },
  );

  const executeEncoded = Effect.fn('systemHarness.executeEncoded')(function* (
    encoded: Extract<
      IEncodedHarnessCommand,
      { origin: 'system' | 'direct' | 'recorded' }
    >,
  ) {
    const store = yield* stores.forCommand(encoded);
    const principal = yield* resolveHarnessPrincipal({
      store,
      command: encoded,
      system,
      framework: false,
    });
    return yield* executeResolved({
      store,
      encoded,
      source: 'original',
      principal,
    });
  });

  const executeContinuation = Effect.fn('systemHarness.executeContinuation')(
    function* (props: {
      store: IHarnessStore;
      continuation: IHarnessContinuation;
    }) {
      const { store, continuation } = props;
      const candidate = structuredClone(continuation);
      const encoded =
        store.kind === 'aggregate'
          ? {
              ...candidate,
              aggregateId: store.aggregateId,
              aggregateName: store.release.name,
              aggregateVersion: store.release.version,
            }
          : {
              ...candidate,
              serviceName: store.release.name,
              serviceVersion: store.release.version,
            };
      // A private declaration allows execution only for the current settlement.
      // A fresh ID has no retained command to expose a forged origin.
      const work = queue[0];
      if (
        (work?.kind !== 'external' && work?.kind !== 'command') ||
        work.store !== store ||
        !isEqual(settlements.get(work)?.continuation, candidate)
      ) {
        yield* lookupExecution(store, encoded);
        return yield* makeZerospinError('system-harness-command-forbidden');
      }
      const owner = yield* stores.forCommand(encoded);
      const principal = yield* resolveHarnessPrincipal({
        store: owner,
        command: encoded,
        system,
        framework: true,
      });
      return yield* executeResolved({
        store: owner,
        encoded,
        source: 'original',
        principal,
      });
    },
  );

  const executeExternal = Effect.fn('systemHarness.executeExternal')(
    function* (props: {
      work: Extract<IQueuedHarnessWork, { kind: 'external' }>;
      readServiceApi: IServiceApiRead;
    }) {
      const { work, readServiceApi } = props;
      const settlement = settlements.get(work);
      if (
        queue[0] !== work ||
        !settlement ||
        !isEqual(settlement.input, work.payload)
      ) {
        return yield* makeZerospinError('system-harness-command-forbidden');
      }
      let observation = settlement.observation;
      if (observation === undefined) {
        yield* countExecution(work.contract.commandName);
        // An interrupt can stop the request, but cannot discard a settled observation.
        observation = yield* Effect.uninterruptibleMask(restore =>
          Effect.fn('systemHarness.settleExternal')(function* () {
            const outcome = yield* restore(
              runHarnessExternal({ work, readServiceApi, provideReleaseLayer }),
            );
            settlement.observation = outcome;
            return outcome;
          })(),
        );
      }
      if (!settlement.continuation) {
        const continuation = yield* buildExternalContinuation(
          work.store.release,
          {
            externalContractName: work.contract.commandName,
            externalContractVersion: work.contract.version,
            payload: work.payload,
            externalOutcome: observation,
          },
        );
        if (continuation === null) return;
        settlement.continuation = {
          ...continuation,
          kind: 'continuation',
          origin: 'external',
          sourceIndex: work.sourceIndex,
          operationIndex: work.externalOrigin.operationIndex,
          id: assignCommandId(harnessAddress(work.store)),
        };
      }
      return yield* executeContinuation({
        store: work.store,
        continuation: settlement.continuation,
      });
    },
  );

  // Only a settled queue entry can issue a private command. A held settlement
  // resumes at local execution with the same frozen input and ID.
  const executeRecorded = Effect.fn('systemHarness.executeRecorded')(function* (
    work: Extract<IQueuedHarnessWork, { kind: 'command' }>,
  ) {
    const settlement = settlements.get(work);
    if (
      queue[0] !== work ||
      !settlement ||
      !isEqual(settlement.input, work.command)
    ) {
      return yield* makeZerospinError('system-harness-command-forbidden');
    }
    const { store } = work;
    if (settlement.continuation === undefined) {
      const recordedCommand = work.command.command;
      const release =
        'aggregateName' in recordedCommand
          ? system.aggregates[recordedCommand.aggregateName]?.releases[
              recordedCommand.aggregateVersion
            ]
          : system.services[recordedCommand.serviceName]?.releases[
              recordedCommand.serviceVersion
            ];
      if (!release) {
        return yield* makeZerospinError('system-harness-owner-unregistered');
      }
      const grant = release.contracts[recordedCommand.commandName];

      let outcome: ICommandSettlement;
      if (
        !Object.hasOwn(release.contracts, recordedCommand.commandName) ||
        grant?.version !== recordedCommand.contractVersion
      ) {
        // A prior assignment must recover its original execution.
        if (settlement.destinationId !== undefined) {
          return yield* makeZerospinError('command-admission-grant-invalid');
        }
        outcome = { _tag: 'AdmissionRefused' };
      } else {
        settlement.destinationId ??= assignCommandId(recordedCommand);
        const destination = yield* executeEncoded({
          ...recordedCommand,
          kind: 'system',
          origin: 'recorded',
          source: work.store.chainAddress,
          sourceIndex: work.sourceIndex,
          operationIndex: work.operationIndex,
          id: settlement.destinationId,
        });

        outcome = destination.outcome;
      }
      const continuation = yield* buildCommandContinuation(store.release, {
        recorded: work.command,
        outcome,
      });
      if (continuation !== null && work.command.continuation) {
        settlement.continuation = {
          ...continuation,
          kind: 'continuation',
          origin: 'command',
          sourceIndex: work.sourceIndex,
          operationIndex: work.operationIndex,
          declaration: structuredClone(work.command.continuation.declaration),
          id: assignCommandId(harnessAddress(store)),
        };
      }
    }

    if (!settlement.continuation) return;
    return yield* executeContinuation({
      store,
      continuation: settlement.continuation,
    });
  });

  return {
    assignCommandId,
    execute,
    executeEncoded,
    executeContinuation,
    executeExternal,
    executeRecorded,
    pendingContinuation,
  };
}

export type IHarnessExecutor = ReturnType<typeof makeHarnessExecutor>;
