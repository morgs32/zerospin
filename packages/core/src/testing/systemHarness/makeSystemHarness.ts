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

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { IAggregateApiRead } from '../../contracts/aggregateApiDependencies.ts';
import {
  UnknownAggregateCommandSchema,
  UnknownServiceCommandSchema,
  type DirectSystemAggregateCommandSchema,
  type DirectSystemServiceCommandSchema,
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
import type { IAnyServiceRelease } from '../../service/types.ts';
import { System } from '../../system/System.ts';
import type { ISystem } from '../../system/types.ts';
import { bindSystemCommands } from '../../systemApi/bindSystemCommands.ts';
import { prepareSystemAggregateCommand } from '../../utils/getSystemApi/prepareSystemAggregateCommand.ts';
import { prepareSystemServiceCommand } from '../../utils/getSystemApi/prepareSystemServiceCommand.ts';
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

    const submitSystemCommand = Effect.fn('systemHarness.submitSystemCommand')(
      function* (
        registered: boolean,
        prepared:
          | ReturnType<typeof prepareSystemAggregateCommand>
          | ReturnType<typeof prepareSystemServiceCommand>,
      ) {
        if (!registered) {
          return yield* makeZerospinError('system-harness-owner-unregistered');
        }
        const command:
          | typeof DirectSystemAggregateCommandSchema.Encoded
          | typeof DirectSystemServiceCommandSchema.Encoded = yield* prepared;
        const execution = yield* executor.executeEncoded({
          ...command,
          id: executor.assignCommandId(command),
        });
        return execution.outcome;
      },
      effect =>
        effect.pipe(
          Effect.catch(error =>
            encodeError(error).pipe(Effect.flatMap(Effect.fail)),
          ),
          Effect.provide(context),
        ),
    );

    const systemApi: ISystemHarnessApi = {
      executeAggregateQuery: input =>
        readCommitted(stores.forAggregate(input), input.query),
      executeServiceQuery: input =>
        readCommitted(stores.forService(input), input.query),
      getAggregateApi: (release, aggregateId) =>
        bindSystemCommands(release.contracts, (contractName, payload) =>
          submitSystemCommand(
            system.aggregates[release.name]?.releases[release.version] ===
              release,
            prepareSystemAggregateCommand<IAnyAggregateRelease, string>(
              release,
              { aggregateId, contractName, payload },
            ),
          ),
        ),
      getServiceApi: release =>
        bindSystemCommands(release.contracts, (contractName, payload) =>
          submitSystemCommand(
            system.services[release.name]?.releases[release.version] ===
              release,
            prepareSystemServiceCommand<IAnyServiceRelease, string>(release, {
              contractName,
              payload,
            }),
          ),
        ),
    };
    const applicationApi: ISystemHarnessApplicationApi = systemApi;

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
          command.kind === 'continuation' ||
          (command.kind === 'system' && command.origin !== 'system')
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
                  yield* executor.executeExternal({ work, readServiceApi });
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
                          release:
                            system.services[serviceName]?.releases[
                              serviceVersion
                            ],
                        }
                      : {
                          destination: {
                            aggregateName,
                            aggregateVersion,
                            aggregateId,
                          },
                          release:
                            system.aggregates[aggregateName]?.releases[
                              aggregateVersion
                            ],
                        };
                  const { destination, release } = consumer;
                  const commandName = selectionCommandName(namespace);
                  const contract = release?.selectionContracts[commandName];
                  if (!contract) {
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
                  yield* executor.execute(
                    {
                      ...destination,
                      id: work.destinationId,
                      kind: 'system',
                      origin: 'selection',
                      commandName,
                      contractVersion: contract.version,
                      sourceIndex,
                      payload: { binding, input },
                    },
                    'selection',
                  );
                  subscription.acknowledgedIndex = sourceIndex;
                } else if (work.kind === 'command') {
                  yield* executor.executeRecorded(work);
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
