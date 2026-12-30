import {
  encodeError,
  ensureZerospinError,
  makeZerospinError,
  type IAnyError,
} from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';

import type { IAggregateApiRead } from '../../contracts/aggregateApiDependencies.ts';
import { buildCommandContinuation } from '../../contracts/buildCommandContinuation.ts';
import {
  UnknownAggregateCommandSchema,
  UnknownServiceCommandSchema,
} from '../../contracts/CommandSchema.ts';
import type { IServiceApiRead } from '../../contracts/serviceApiDependencies.ts';
import { makeOwnerReleaseLayerProvider } from '../../execution/provideReleaseLayer.ts';
import type { ReadDescription } from '../../models/make/makeQueryDbVersion.ts';
import { executeQuerySelection } from '../../models/reads/executeQuerySelection.ts';
import {
  selectionCommandName,
  type ISelectionInput,
} from '../../models/selectionInput.ts';
import { resolveModels } from '../../models/selectionModels.ts';
import { System } from '../../system/System.ts';
import type { ISystem } from '../../system/types.ts';
import { bindActors } from '../../systemApi/bindActors.ts';
import { UlidMonotonicFactory } from '../../utils/UlidMonotonicFactory.ts';

import type {
  IHarnessOwnerStore,
  IQueuedHarnessWork,
} from './executionTypes.ts';
import { openHarnessAggregateSession } from './harnessAggregateSession.ts';
import { makeHarnessExecutor } from './makeHarnessExecutor.ts';
import { makeHarnessStores } from './makeHarnessStores.ts';
import { readHarnessReleaseApi } from './readHarnessReleaseApi.ts';
import { makeHarnessAgents } from './reconcileHarnessAgents.ts';
import { runHarnessExternal } from './runHarnessExternal.ts';
import type {
  ISystemHarness,
  ISystemHarnessApi,
  ISystemHarnessApplicationApi,
  ISystemHarnessCommand,
} from './types.ts';

type IHarnessOptions<
  SYSTEM extends ISystem,
  SERVICES,
  REQUIREMENTS,
> = Readonly<{
  system: SYSTEM;
  layer?: (
    api: ISystemHarnessApplicationApi,
  ) => Layer.Layer<SERVICES, IAnyError, REQUIREMENTS>;
}>;

/** A scoped local host for authored System behavior, with no distributed runtime. */
export function makeSystemHarness<
  SYSTEM extends ISystem,
  SERVICES = never,
  REQUIREMENTS = never,
>(
  props: IHarnessOptions<SYSTEM, SERVICES, REQUIREMENTS>,
): Effect.Effect<
  ISystemHarness<SYSTEM>,
  IAnyError,
  Scope.Scope | Exclude<REQUIREMENTS, System>
>;
export function makeSystemHarness(
  props: IHarnessOptions<ISystem, never, unknown>,
): Effect.Effect<ISystemHarness<ISystem>, IAnyError, unknown> {
  return Effect.gen(function* () {
    const { system, layer } = props;
    const caller = yield* Effect.context<unknown>();
    const framework = yield* Layer.build(UlidMonotonicFactory);
    let context = Context.add(Context.merge(framework, caller), System, system);
    const provideReleaseLayer = makeOwnerReleaseLayerProvider(
      yield* Effect.scope,
    );
    const queue: IQueuedHarnessWork[] = [];
    const stores = yield* makeHarnessStores({ system, queue });
    const agents = yield* makeHarnessAgents(system);
    const flushing = yield* Semaphore.make(1);
    let flushExecutions: number | null = null;

    const countExecution = (invocation: string) =>
      Effect.suspend(() => {
        if (flushExecutions === null) {
          return Effect.void;
        }
        if (flushExecutions >= 1000) {
          return makeZerospinError({
            code: 'system-harness-work-limit',
            message: 'flush exceeded 1,000 executions.',
            extra: { pending: queue.length, invocation },
          });
        }
        flushExecutions += 1;
        return Effect.void;
      });

    const readAggregateApi: IAggregateApiRead = (
      _alias,
      release,
      aggregateId,
      name,
      input,
    ) =>
      Effect.gen(function* () {
        const store = yield* stores.forAggregate({
          aggregateName: release.name,
          aggregateVersion: release.version,
          aggregateId,
        });
        if (store.release !== release) {
          return yield* makeZerospinError('system-harness-owner-unregistered');
        }
        const method = release.api[name];
        if (!method) {
          return yield* makeZerospinError('aggregate-api-method-unavailable');
        }
        return yield* readHarnessReleaseApi({ store, method, input });
      }).pipe(
        Effect.mapError(error =>
          ensureZerospinError({ code: 'aggregate-api-read-failed', error }),
        ),
        Effect.provide(context),
      );

    const executor = makeHarnessExecutor({
      system,
      readAggregateApi,
      stores,
      queue,
      countExecution,
      agents,
      provideReleaseLayer,
    });

    const readCommitted = <A>(
      ownerStore: Effect.Effect<IHarnessOwnerStore, IAnyError, Scope.Scope>,
      query: ReadDescription<A>,
    ) =>
      Effect.gen(function* () {
        const store = yield* ownerStore;
        return yield* executeQuerySelection({
          db: store.db,
          ...resolveModels(store.release),
          selection: query,
        });
      }).pipe(
        Effect.catch(error =>
          encodeError(error).pipe(Effect.flatMap(Effect.fail)),
        ),
        Effect.provide(context),
      );

    const systemApi: ISystemHarnessApi = {
      executeAggregateQuery: input =>
        readCommitted(stores.forAggregate(input), input.query),
      executeServiceQuery: input =>
        readCommitted(stores.forService(input), input.query),
    };

    const applicationApi: ISystemHarnessApplicationApi = {
      executeServiceQuery: systemApi.executeServiceQuery,
      getServiceApi: release => ({
        actors: bindActors({ system: release.actors.system }, input =>
          Effect.gen(function* () {
            const encoded = {
              ...input,
              serviceName: release.name,
              serviceVersion: release.version,
            };
            if (
              system.services[release.name]?.releases[release.version] !==
              release
            ) {
              return yield* makeZerospinError(
                'system-harness-owner-unregistered',
              );
            }
            const command = yield* executor.decodeCommand({
              ...encoded,
              id: executor.assignCommandId(encoded),
            });
            const execution = yield* executor.execute(command);
            return execution.outcome;
          }).pipe(
            Effect.catch(error =>
              encodeError(error).pipe(Effect.flatMap(Effect.fail)),
            ),
            Effect.provide(context),
          ),
        ),
      }),
    };

    if (layer !== undefined) {
      const app = yield* Layer.build(layer(applicationApi)).pipe(
        Effect.provide(context),
      );
      context = Context.merge(context, app);
    }

    const push = (input: ISystemHarnessCommand) =>
      Effect.gen(function* () {
        const command = yield* Effect.gen(function* () {
          if ('aggregateName' in input) {
            return yield* Schema.decodeUnknownEffect(
              UnknownAggregateCommandSchema,
            )(input, { onExcessProperty: 'error' });
          }
          return yield* Schema.decodeUnknownEffect(UnknownServiceCommandSchema)(
            input,
            { onExcessProperty: 'error' },
          );
        }).pipe(
          Effect.mapError(() =>
            makeZerospinError('system-harness-command-invalid'),
          ),
        );
        if (
          command.kind === 'actor' &&
          (command.origin === 'recorded' || command.origin === 'selection')
        ) {
          return yield* makeZerospinError('system-harness-command-forbidden');
        }
        const execution = yield* executor.execute(command, 'push');
        if (Exit.isFailure(execution.exit)) {
          return yield* Effect.failCause(execution.exit.cause);
        }
        return execution.exit.value;
      }).pipe(Effect.provide(context));

    const readServiceApi: IServiceApiRead = (_alias, release, name, input) =>
      Effect.gen(function* () {
        if (
          system.services[release.name]?.releases[release.version] !== release
        ) {
          return yield* makeZerospinError('system-harness-owner-unregistered');
        }
        const store = yield* stores.forService({
          serviceName: release.name,
          serviceVersion: release.version,
        });
        const method = release.api[name];
        if (!method) {
          return yield* makeZerospinError('service-api-method-unavailable');
        }
        return yield* readHarnessReleaseApi({ store, method, input });
      }).pipe(
        Effect.mapError(error =>
          ensureZerospinError({ code: 'service-api-read-failed', error }),
        ),
        Effect.provide(context),
      );

    const flush = () =>
      flushing
        .withPermits(1)(
          Effect.gen(function* () {
            flushExecutions = 0;
            for (const service of Object.values(system.services)) {
              for (const agent of Object.values(service.agents ?? {})) {
                yield* stores.forService(agent);
              }
            }
            while (true) {
              while (queue.length > 0) {
                const work = queue[0];
                if (work === undefined) {
                  break;
                }
                if (work.kind === 'external') {
                  yield* runHarnessExternal({
                    work,
                    readServiceApi,
                    executor,
                    countExecution,
                    provideReleaseLayer,
                  });
                } else if (work.kind === 'selection') {
                  const { subscription, changes, sourceIndex, store } = work;
                  const { binding, acknowledgedIndex } = subscription;
                  const {
                    aggregateName,
                    aggregateVersion,
                    aggregateId,
                    serviceName,
                    serviceVersion,
                    namespace,
                  } = binding;
                  const consumer =
                    store.kind === 'aggregate'
                      ? {
                          destination: { serviceName, serviceVersion },
                          actor:
                            system.services[serviceName]?.releases[
                              serviceVersion
                            ]?.actors.system,
                        }
                      : {
                          destination: {
                            aggregateName,
                            aggregateVersion,
                            aggregateId,
                          },
                          actor:
                            system.aggregates[aggregateName]?.releases[
                              aggregateVersion
                            ]?.actors.system,
                        };
                  const { destination, actor } = consumer;
                  const commandName = selectionCommandName(namespace);
                  const contract = actor?.contracts[commandName];
                  if (!actor || !contract) {
                    return yield* makeZerospinError(
                      'command-admission-grant-invalid',
                    );
                  }
                  const input: ISelectionInput =
                    acknowledgedIndex === null
                      ? { _tag: 'Initial', sourceIndex, changes }
                      : {
                          _tag: 'Delta',
                          sourceIndex,
                          previousSourceIndex: acknowledgedIndex,
                          changes,
                        };
                  work.destinationId ??= executor.assignCommandId(destination);
                  yield* executor.execute({
                    ...destination,
                    id: work.destinationId,
                    kind: 'actor',
                    origin: 'selection',
                    actorName: 'system',
                    actorVersion: actor.version,
                    commandName,
                    contractVersion: contract.version,
                    sourceIndex,
                    payload: { binding, input },
                  });
                  subscription.acknowledgedIndex = sourceIndex;
                } else if (work.kind === 'command') {
                  const input = work.command.command;
                  const actor = (
                    'aggregateName' in input
                      ? system.aggregates[input.aggregateName]?.releases[
                          input.aggregateVersion
                        ]
                      : system.services[input.serviceName]?.releases[
                          input.serviceVersion
                        ]
                  )?.actors.system;
                  if (!actor) {
                    return yield* makeZerospinError(
                      'command-admission-grant-invalid',
                    );
                  }
                  work.destinationId ??= executor.assignCommandId(input);
                  const destination = yield* executor.execute(
                    yield* executor.decodeCommand({
                      ...input,
                      kind: 'actor',
                      actorName: 'system',
                      actorVersion: actor.version,
                      origin: 'recorded',
                      source: work.store.chainAddress,
                      sourceIndex: work.sourceIndex,
                      operationIndex: work.operationIndex,
                      id: work.destinationId,
                    }),
                  );
                  const continuation = yield* provideReleaseLayer(
                    work.store.release,
                    buildCommandContinuation(work.store.release, {
                      recorded: work.command,
                      outcome: destination.outcome,
                    }),
                  );
                  if (continuation !== null && work.command.continuation) {
                    const store = work.store;
                    work.continuationId ??= executor.assignCommandId(
                      store.kind === 'aggregate'
                        ? {
                            aggregateName: store.release.name,
                            aggregateId: store.aggregateId,
                          }
                        : { serviceName: store.release.name },
                    );
                    yield* executor.executeContinuation(store, {
                      ...continuation,
                      kind: 'continuation',
                      origin: 'command',
                      branch:
                        destination.outcome._tag === 'Success'
                          ? 'onSuccess'
                          : 'onFailure',
                      sourceIndex: work.sourceIndex,
                      operationIndex: work.operationIndex,
                      declaration: work.command.continuation.declaration,
                      id: work.continuationId,
                    });
                  }
                } else {
                  work.id ??= executor.assignCommandId(work.command);
                  yield* executor.execute(
                    { ...work.command, id: work.id },
                    'scheduled',
                  );
                }
                queue.shift();
              }
              yield* agents.reconcile(stores.list(), queue);
              if (queue.length === 0) return;
            }
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                flushExecutions = null;
              }),
            ),
          ),
        )
        .pipe(
          Effect.provide(context),
          Effect.mapError(error =>
            ensureZerospinError({
              code: 'system-harness-execution-failed',
              error,
            }),
          ),
        );

    return {
      push,
      flush,
      systemApi,
      openAggregateSession: input =>
        openHarnessAggregateSession({
          ...input,
          system,
          readAggregateApi,
          executor,
          stores,
          provideReleaseLayer,
        }).pipe(Effect.provide(context)),
    } satisfies ISystemHarness<ISystem>;
  });
}
