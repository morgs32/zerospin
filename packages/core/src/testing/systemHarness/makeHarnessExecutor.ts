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
import { runOwnerEvaluatedCommandHook } from '../../commandSchedule/runOwnerEvaluatedCommandHook.ts';
import { AdapterRefused } from '../../contracts/AdapterRefused.ts';
import type { IAggregateApiRead } from '../../contracts/aggregateApiDependencies.ts';
import { applyAdmittedSubscriptionTx } from '../../contracts/applyAdmittedSubscriptionTx.ts';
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
import { encodePayload } from '../../contracts/encodePayload.ts';
import type { IEvaluatedAggregateOperation } from '../../contracts/evaluatedAggregateCommand.ts';
import { buildExternalContinuation } from '../../contracts/externalExecution/buildExternalContinuation.ts';
import type { IExternalOutcome } from '../../contracts/ExternalOutcomeSchema.ts';
import { encodeCommandRefusal } from '../../contracts/failureCodec.ts';
import { nextCommandUuidV7 } from '../../contracts/nextCommandUuidV7.ts';
import type { IRecordedCommand } from '../../contracts/RecordedCommandSchema.ts';
import type { IServiceApiRead } from '../../contracts/serviceApiDependencies.ts';
import {
  AdmittedAggregateSubscriptionCommandSchema,
  AdmittedServiceSubscriptionCommandSchema,
  isSubscriptionCommand,
  type IAdmittedAggregateSubscriptionCommand,
  type IAdmittedServiceSubscriptionCommand,
} from '../../contracts/subscriptionCommand.ts';
import type {
  IAggregateCommand,
  IContractFailure,
  IEncodedCommand,
  IServiceCommand,
} from '../../contracts/types.ts';
import { makeTx } from '../../drizzle/make/makeTx.ts';
import type { ITx } from '../../drizzle/types.ts';
import { withSavepoint } from '../../drizzle/withSavepoint.ts';
import type { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';
import { validateIdentityPayload } from '../../identity/validateIdentityPayload.ts';
import type { ISystem } from '../../system/types.ts';
import { sha256 } from '../../utils/sha256.ts';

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

const decodeHarnessSubscriptionAdmission = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.toType(AdmittedAggregateSubscriptionCommandSchema),
    Schema.toType(AdmittedServiceSubscriptionCommandSchema),
  ]),
  { onExcessProperty: 'error' },
);

const applyHarnessSubscriptionTx = makeTx('systemHarness.applySubscription')(
  function* (
    tx: ITx,
    props: {
      store: IHarnessOwnerStore;
      admitted:
        | IAdmittedAggregateSubscriptionCommand
        | IAdmittedServiceSubscriptionCommand;
    },
  ) {
    const { store, admitted } = props;
    const operations = yield* applyAdmittedSubscriptionTx({
      tx,
      release: store.release,
      command: admitted,
      aggregateId: store.kind === 'aggregate' ? store.aggregateId : undefined,
    });
    const evaluation = {
      outcome: {
        _tag: 'Success' as const,
        success: null,
        finalizedAt: admitted.admittedAt,
      },
      operations,
      dispositionChainHash: sha256(JSON.stringify([admitted.id, operations])),
    };
    if (store.kind === 'aggregate' && 'aggregateIndex' in admitted) {
      yield* runOwnerEvaluatedCommandHook(tx, {
        aggregateRelease: store.release,
        command: { ...admitted, ...evaluation },
      });
    } else if (store.kind === 'service' && 'serviceIndex' in admitted) {
      yield* runOwnerEvaluatedCommandHook(tx, {
        serviceRelease: store.release,
        command: { ...admitted, ...evaluation },
      });
    }
    return operations;
  },
);

/** Own command identity, local outcomes and completion after model commitment. */
export function makeHarnessExecutor(props: {
  system: ISystem;
  readAggregateApi: IAggregateApiRead;
  stores: Effect.Success<ReturnType<typeof makeHarnessStores>>;
  queue: IQueuedHarnessWork[];
  indexByChain: Map<string, number>;
  countExecution: (invocation: string) => Effect.Effect<void, IAnyError>;
  provideReleaseLayer: ReturnType<typeof makeOwnerReleaseLayerProvider>;
}) {
  const {
    system,
    stores,
    queue,
    indexByChain,
    countExecution,
    readAggregateApi,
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

  const subscriptionHistory = new Map<
    string,
    (
      | IAdmittedAggregateSubscriptionCommand
      | IAdmittedServiceSubscriptionCommand
    )[]
  >();
  const subscriptionProgress = new WeakMap<IHarnessOwnerStore, number>();
  const applyPendingSubscriptions = Effect.fn(
    'systemHarness.applyPendingSubscriptions',
  )(function* (store: IHarnessOwnerStore) {
    const history = subscriptionHistory.get(store.chainAddress);
    if (history === undefined) return;
    let cursor = subscriptionProgress.get(store) ?? 0;
    // Advance this release only after its local transaction commits.
    while (cursor < history.length) {
      yield* applyHarnessSubscriptionTx(store.db, {
        store,
        admitted: history[cursor]!,
      }).pipe(
        Effect.mapError(error =>
          error === AdapterRefused
            ? makeZerospinError('contract-down-adapter-refused')
            : error,
        ),
      );
      subscriptionProgress.set(store, ++cursor);
    }
  });
  const flushSubscriptions = Effect.fn('systemHarness.flushSubscriptions')(
    function* (reportStalls = true) {
      const applications = yield* Effect.forEach(
        stores
          .list()
          .filter(store => subscriptionHistory.has(store.chainAddress)),
        store =>
          Effect.exit(
            store.execution.withPermits(1)(applyPendingSubscriptions(store)),
          ),
      );
      const stalled = applications.find(Exit.isFailure);
      if (reportStalls && stalled)
        return yield* Effect.failCause(stalled.cause);
    },
  );

  const requireSubscriptionProgress = (store: IHarnessOwnerStore) =>
    (subscriptionProgress.get(store) ?? 0) <
    (subscriptionHistory.get(store.chainAddress)?.length ?? 0)
      ? makeZerospinError('selection-outcome-missing')
      : Effect.void;

  const admitSubscription = Effect.fn('systemHarness.admitSubscription')(
    function* (work: Extract<IQueuedHarnessWork, { kind: 'selection' }>) {
      const { binding, acknowledgedIndex } = work.subscription;
      const { store: publisher, sourceIndex, delivery } = work;
      const aggregatePublisher = publisher.kind === 'aggregate';
      const destination = aggregatePublisher
        ? yield* stores.forService(binding)
        : yield* stores.forAggregate(binding);
      const declared = Object.hasOwn(
        destination.release.subscriptions,
        binding.namespace,
      )
        ? destination.release.subscriptions[binding.namespace]
        : undefined;
      if (
        !declared ||
        declared.version !== publisher.release.version ||
        declared.actor !== publisher.release.actors[binding.actorName] ||
        declared.actor.version !== binding.actorVersion ||
        (aggregatePublisher
          ? !('aggregate' in declared) ||
            declared.aggregate !== publisher.release.definition ||
            publisher.aggregateId !== binding.aggregateId
          : !('service' in declared) ||
            declared.service !== publisher.release.definition)
      ) {
        return yield* makeZerospinError('selection-binding-mismatch');
      }

      const payload = {
        subscription: binding.namespace,
        ...(aggregatePublisher
          ? { sourceAggregateId: publisher.aggregateId }
          : {}),
      };
      const source = {
        origin: 'subscription',
        publisherName: publisher.release.name,
        publisherVersion: publisher.release.version,
        contractVersion: 1,
        sourceIndex,
        ...(!aggregatePublisher ? { aggregateId: binding.aggregateId } : {}),
      };
      const command =
        delivery._tag === 'End'
          ? { ...source, commandName: 'endSubscription', payload }
          : acknowledgedIndex === null
            ? {
                ...source,
                commandName: 'startSubscription',
                payload: { ...payload, rows: delivery.changes.upserted },
              }
            : {
                ...source,
                commandName: 'applySubscriptionDelta',
                payload: {
                  ...payload,
                  previousSourceIndex: acknowledgedIndex,
                  ...delivery.changes,
                },
              };
      if (
        !isSubscriptionCommand(command) ||
        (acknowledgedIndex === null &&
          (delivery._tag === 'End' || delivery.changes.deleted.length > 0)) ||
        (acknowledgedIndex !== null && sourceIndex < acknowledgedIndex)
      )
        return yield* makeZerospinError('command-admission-grant-invalid');

      // All releases share the Chain permit with authored execution. An
      // authorization that suspends cannot let a private command take a
      // position ahead of an authored command using the earlier view.
      yield* destination.execution.withPermits(1)(
        Effect.gen(function* () {
          yield* countExecution(command.commandName);
          const admittedAt = new Date(yield* Clock.currentTimeMillis);
          // Reserve one Chain position, then acknowledge delivery before any VersionRepo applies it.
          const position =
            (indexByChain.get(destination.chainAddress) ?? 0) + 1;
          const fields = {
            ...command,
            admittedAt,
            id: assignCommandId(harnessAddress(destination)),
          };
          const address =
            destination.kind === 'aggregate'
              ? {
                  aggregateName: destination.release.name,
                  aggregateIndex: position,
                }
              : {
                  serviceName: destination.release.name,
                  serviceIndex: position,
                };
          const admitted = yield* decodeHarnessSubscriptionAdmission({
            ...fields,
            ...address,
          }).pipe(
            mapParseError({
              code: 'command-admission-grant-invalid',
              prefix: 'Invalid admitted subscription command',
            }),
          );
          advanceChain(destination);
          const history =
            subscriptionHistory.get(destination.chainAddress) ?? [];
          history.push(structuredClone(admitted));
          subscriptionHistory.set(destination.chainAddress, history);
          work.subscription.acknowledgedIndex = sourceIndex;
        }),
      );
    },
  );

  const executeAtStore = Effect.fn('systemHarness.execute')(function* (props: {
    store: IHarnessOwnerStore;
    command: ISystemHarnessCommand;
    encoded: IEncodedHarnessCommand;
    principal: Effect.Success<ReturnType<typeof resolveHarnessPrincipal>>;
    access: Effect.Effect<IActorAccess, IAnyError> | undefined;
  }) {
    const { store, command, encoded, principal, access } = props;
    const { contract } = principal;
    const key = commandKey(store, encoded.id);
    const previous = yield* lookupExecution(store, encoded);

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
    yield* applyPendingSubscriptions(store);
    // Under the store permit, a denial finalizes this original without running
    // its program. An unavailable policy leaves no outcome and can be retried.
    const actorAccess = access && (yield* access);
    const denied =
      actorAccess?._tag === 'ActorAccessDenied'
        ? makeZerospinError('actor-access-denied')
        : undefined;
    yield* countExecution(encoded.commandName);
    const sourceIndex = (indexByChain.get(store.chainAddress) ?? 0) + 1;
    const finalize = makeTx('systemHarness.finalize')(function* (tx: ITx) {
      const exit = denied
        ? Exit.fail(denied)
        : yield* Effect.exit(
            withSavepoint({
              tx,
              program: ({ tx: nested }) =>
                executeHarnessCommand(nested, {
                  store,
                  command,
                  principal: { ...principal, actorAccess },
                }),
            }),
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
        const failure = yield* encodeCommandRefusal({
          contract,
          cause: exit.cause,
        });
        outcome = { _tag: 'Failure', failure, finalizedAt };
        resultExit = Exit.failCause(exit.cause);
      }
      const work = Exit.isSuccess(exit) ? exit.value.work : [];
      const operations: IEvaluatedAggregateOperation[] = Exit.isSuccess(exit)
        ? [...exit.value.modelOperations]
        : [];
      for (const entry of work) {
        if (entry.kind === 'command') {
          const reference = entry.continuation;
          operations.push({
            operationName: 'command',
            operationIndex: entry.operationIndex,
            command: entry.command,
            ...(reference === undefined ? {} : { continuation: reference }),
          });
        }
        if (entry.kind === 'external') {
          operations.push({
            operationName: 'external',
            operationIndex: entry.externalOrigin.operationIndex,
            externalContractName: entry.contract.commandName,
            externalContractVersion: entry.contract.version,
            payload: entry.payload,
            ...(entry.continuation ? { continuation: entry.continuation } : {}),
          });
        }
      }
      operations.sort((a, b) => a.operationIndex - b.operationIndex);
      const evaluation = {
        outcome,
        dispositionChainHash: sha256(
          JSON.stringify([encoded.id, sourceIndex, outcome]),
        ),
        operations,
        ...(actorAccess ? { actorAccess } : {}),
      };
      if (store.kind === 'aggregate' && 'aggregateName' in encoded) {
        yield* runOwnerEvaluatedCommandHook(tx, {
          aggregateRelease: store.release,
          command: { ...encoded, ...evaluation, aggregateIndex: sourceIndex },
        });
      } else if (store.kind === 'service' && 'serviceName' in encoded) {
        yield* runOwnerEvaluatedCommandHook(tx, {
          serviceRelease: store.release,
          command: { ...encoded, ...evaluation, serviceIndex: sourceIndex },
        });
      }
      return { outcome, resultExit, work };
    });
    return yield* store.publication.withPermits(1)(
      Effect.gen(function* () {
        const {
          outcome,
          resultExit,
          work: emitted,
        } = yield* provideReleaseLayer(store.release, finalize(store.db));
        const execution: IHarnessExecution = {
          command: structuredClone(encoded),
          exit: resultExit,
          outcome: structuredClone(outcome),
        };
        cache.set(key, execution);
        advanceChain(store);
        for (const work of emitted) {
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
        return execution;
      }),
    );
  });

  const execute = (
    inputCommand: ISystemHarnessCommand,
    source: 'original' | 'push' | 'scheduled' = 'original',
  ) =>
    Effect.gen(function* () {
      const store = yield* stores.forCommand(inputCommand);
      const principal = yield* resolveHarnessPrincipal({
        store,
        command: inputCommand,
        system,
        framework: false,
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

  const executeScheduled = (encoded: IEncodedHarnessCommand) =>
    Effect.gen(function* () {
      const store = yield* stores.forCommand(encoded);
      const principal = yield* resolveHarnessPrincipal({
        store,
        command: encoded,
        system,
        framework: true,
      });
      return yield* executeResolved({
        store,
        encoded,
        source: 'scheduled',
        principal,
      });
    });

  const executeResolved = Effect.fn('systemHarness.executeResolved')(
    function* (props: {
      store: IHarnessOwnerStore;
      encoded: IEncodedHarnessCommand;
      source: 'original' | 'push' | 'scheduled';
      principal: Effect.Success<ReturnType<typeof resolveHarnessPrincipal>>;
    }) {
      const { store, encoded, source, principal } = props;
      const { actor, claims, contract } = principal;
      const command = {
        ...encoded,
        // resolveHarnessPrincipal requires the addressed contract version, so
        // this decode validates fresh input without invoking replay adapters.
        payload: yield* decodeAndAdaptPayload(contract, {
          command: encoded,
        }).pipe(
          Effect.mapError(error =>
            error === AdapterRefused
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
            command.origin === 'session' && actor.kind === 'aggregate',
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
        if (source === 'push' && !cache.has(commandKey(store, encoded.id))) {
          yield* requireUnexpired(claims);
          if ((yield* access)._tag === 'ActorAccessDenied') {
            return yield* makeZerospinError('session-access-revoked');
          }
          yield* requireUnexpired(claims);
        }
      }

      // The policy read can be interrupted. Keep the owner outcome and its
      // the local schedule changes together once execution starts.
      return yield* store.execution.withPermits(1)(
        Effect.uninterruptibleMask(restore =>
          executeAtStore({
            store,
            command,
            encoded,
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
      { origin: 'direct' | 'operation' }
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
          origin: 'continuation',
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
          origin: 'operation',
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
          origin: 'continuation',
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
    admitSubscription,
    flushSubscriptions,
    requireSubscriptionProgress,
    execute,
    executeEncoded,
    executeContinuation,
    executeExternal,
    executeRecorded,
    pendingContinuation,
    executeScheduled,
  };
}

export type IHarnessExecutor = ReturnType<typeof makeHarnessExecutor>;
