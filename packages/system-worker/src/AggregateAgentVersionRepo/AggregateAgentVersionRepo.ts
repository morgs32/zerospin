import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAgentNodeSnapshot } from '../agentNodeRepo/agentNodeRuntimeTypes.js';
import { applyEvaluatedCommands } from '../aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommands.js';
import { getAgentSnapshot } from '../aggregateProjection/getSnapshot/getSnapshot.js';
import {
  makeExposedCommandOutbox,
  type IExposedCommandOutbox,
} from '../aggregateProjection/makeExposedCommandOutbox.js';
import type { AggregateVersionChain } from '../AggregateVersionChain/AggregateVersionChain.js';
import {
  EvaluatedAggregateCommandSchema,
  type IEvaluatedAggregateCommand,
} from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import {
  agentWorkerConfig,
  requireAgentWorkerConfig,
} from '../makeDORepo/makeDORepo.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { AgentProjectionReceiver } from '../projection/AgentProjectionReceiver.js';
import { makeAgentEnrollment } from '../projection/makeAgentEnrollment.js';
import { receiveProjectionPage } from '../projection/receiveProjectionPage.js';
import { RepoServicesLive } from '../repoServices/RepoServicesLive.js';
import { readBranchImport } from '../resourceBranch/importBranchPage.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';

import { aggregateAgentVersionRepoMigratableDORepoConfig } from './aggregateAgentVersionRepoMigratableDORepoConfig.js';

const decodePage = Schema.decodeUnknownSync(
  Schema.Struct({
    rows: Schema.Array(Schema.toType(EvaluatedAggregateCommandSchema)),
    lastIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
);

/** Materialize the exact agent view and durably publish selected deltas to its history Chain. */
export class AggregateAgentVersionRepo extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateAgentVersionRepo',
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_AGENT_VERSION_REPO',
    migratableDORepoConfig: aggregateAgentVersionRepoMigratableDORepoConfig,
  },
) {
  get #config() {
    return requireAgentWorkerConfig(this[agentWorkerConfig]);
  }
  readonly recoveryRegistry = makeRecoveryRegistry<unknown>({
    storage: this.ctx.storage,
  });

  readonly #exposedCommandOutbox: IExposedCommandOutbox =
    makeExposedCommandOutbox({
      db: this.db,
      key: this.key,
      RpcTarget,
      managedRuntime: this.#config.managedRuntime,
      recoveryRegistry: this.recoveryRegistry,
      runInvocation: runWorkerInvocation,
      background: promise => this.ctx.waitUntil(promise),
    });

  #materializedIndex() {
    const table = this.schema.materializationHead;
    return this.db.select().from(table).get()?.aggregateIndex ?? 0;
  }

  readonly #enrollment = makeAgentEnrollment({
    db: this.db,
    recoveryRegistry: this.recoveryRegistry,
    indexColumn: this.schema.materializationHead.aggregateIndex,
    models: Effect.gen({ self: this }, function* () {
      const system = yield* System;
      const release = yield* getByKeyOrThrow({
        record: system.aggregates[this.key.aggregateName]?.releases ?? {},
        key: this.key.aggregateVersion,
        recordKind: 'aggregate versions',
      });
      return release.models;
    }),
    advance: () =>
      this.env.ZEROSPIN_AGENT_WORKER.advanceAggregateAgentEnrollment(this.key),
  });

  readImportProgress() {
    return readBranchImport(this.db);
  }

  importOwnerPage(
    cursor: IResourceBranchCursor | null,
    page: IResourceBranchPage,
  ): Promise<
    IRpcEnvelope<IResourceBranchCheckpoint | null, IZerospinErrorJson>
  > {
    return this.#config.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(this.#enrollment.importOwnerPage(cursor, page)),
    );
  }

  override onRepoStartup() {
    return Effect.all(
      [this.#enrollment.start(), this.#exposedCommandOutbox.wake()],
      { discard: true },
    );
  }

  agentVersionChainFanoutSubscriber(
    sourceKey: Parameters<typeof AggregateVersionChain.getRepo>[0]['key'],
  ): AgentProjectionReceiver<IEvaluatedAggregateCommand> {
    if (
      sourceKey.systemId !== this.key.systemId ||
      sourceKey.aggregateId !== this.key.aggregateId ||
      sourceKey.aggregateName !== this.key.aggregateName ||
      sourceKey.aggregateVersion !== this.key.aggregateVersion
    ) {
      throw makeZerospinError('fanout-source-key-mismatch');
    }
    return new AgentProjectionReceiver(page => {
      const { rows } = decodePage(page, { onExcessProperty: 'error' });
      return this.#config.managedRuntime.runPromise(
        this.#enrollment.requireReady().pipe(
          Effect.andThen(
            receiveProjectionPage({
              apply: applyEvaluatedCommands({
                rows,
                db: this.db,
                key: this.key,
              }),
              outbox: this.#exposedCommandOutbox,
              currentIndex: () => this.#materializedIndex(),
            }),
          ),
          Effect.provide(RepoServicesLive),
          effect => makeWorkerRpcEnvelope(effect),
        ),
      );
    });
  }

  finishEnrollment() {
    return this.#config.managedRuntime.runPromise(
      this.#enrollment.finish.pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  getNodeSnapshot(): Promise<
    IRpcEnvelope<
      Extract<IAgentNodeSnapshot, { aggregateVersion: number }>,
      IZerospinErrorJson
    >
  > {
    return this.#config.managedRuntime.runPromise(
      this.#enrollment.requireReady().pipe(
        Effect.andThen(
          getAgentSnapshot({
            db: this.db,
            key: this.key,
            publishExposedCommandsThrough: index =>
              this.#exposedCommandOutbox.drain(index),
          }),
        ),
        Effect.provide(RepoServicesLive),
        effect => makeWorkerRpcEnvelope(effect),
      ),
    );
  }

  override onAlarm(): Promise<void> {
    return this.#config.managedRuntime.runPromise(
      runWorkerInvocation(this.recoveryRegistry.run()),
    );
  }
}
