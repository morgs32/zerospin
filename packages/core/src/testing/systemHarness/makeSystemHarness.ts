import {
  encodeError,
  ensureZerospinError,
  makeZerospinError,
  type IAnyError,
} from '@zerospin/error';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { readDueCommandSchedule } from '../../commandSchedule/applyCommandSchedules.ts';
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
    const indexByChain = new Map<string, number>();
    const stores = yield* makeHarnessStores({ system, queue, indexByChain });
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
        yield* executor.requireSubscriptionProgress(store);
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
      indexByChain,
      countExecution,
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
          command.origin === 'continuation' ||
          command.origin === 'operation'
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
        yield* executor.requireSubscriptionProgress(store);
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
            while (true) {
              while (queue.length > 0) {
                const work = queue[0];
                if (work === undefined) {
                  break;
                }
                if (work.kind === 'external') {
                  yield* executor.flushSubscriptions(false);
                  yield* executor.executeExternal({ work, readServiceApi });
                } else if (work.kind === 'selection') {
                  yield* executor.admitSubscription(work).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        queue.shift();
                      }),
                    ),
                    Effect.uninterruptible,
                  );
                  continue;
                } else if (work.kind === 'command') {
                  yield* executor.executeRecorded(work);
                } else {
                  work.id ??= executor.assignCommandId(work.command);
                  yield* executor.executeScheduled({
                    ...work.command,
                    id: work.id,
                  });
                }
                queue.shift();
              }
              yield* executor.flushSubscriptions();
              const now = yield* Clock.currentTimeMillis;
              for (const store of stores.list()) {
                const { name, version } = store.release;
                const owner =
                  store.kind === 'aggregate'
                    ? system.aggregates[name]
                    : system.services[name];
                if (owner?.scheduleDispatcher !== version) continue;
                const due = readDueCommandSchedule(store.db, now);
                if (!due) continue;
                const input = {
                  origin: 'scheduled' as const,
                  commandName: due.commandName,
                  contractVersion: due.contractVersion,
                  payload: due.payload,
                  schedule: { key: due.key, sourceIndex: due.sourceIndex },
                };
                queue.push({
                  kind: 'scheduled',
                  command:
                    store.kind === 'aggregate'
                      ? {
                          ...input,
                          aggregateName: name,
                          aggregateVersion: version,
                          aggregateId: store.aggregateId,
                        }
                      : {
                          ...input,
                          serviceName: name,
                          serviceVersion: version,
                        },
                });
              }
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
      endAggregateSubscription: stores.endAggregateSubscription,
      endServiceSubscription: stores.endServiceSubscription,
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
