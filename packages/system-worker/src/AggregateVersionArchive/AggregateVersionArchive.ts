import {
  EvaluatedAggregateCommandSchema,
  type IEvaluatedAggregateCommand,
} from '@zerospin/core/contracts/evaluatedAggregateCommand';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
  prettyUnknownFailure,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { DurableObject } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  readAggregateArchiveTip,
  readLocalAggregateHistoryCommand,
  readLocalAggregateHistoryPage,
} from '../AggregateVersionChain/aggregateHistoryStorage.js';
import { hasInvalidActorIdentity } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { makeMigratableDORepo } from '../makeMigratableDORepo/makeMigratableDORepo.js';
import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';
import { authoredReleaseRepoRuntime } from '../workerConfiguration/workerConfiguration.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';

import { aggregateVersionArchiveDbConfig } from './aggregateVersionArchiveDbConfig.js';
import { aggregateVersionArchiveName } from './aggregateVersionArchiveName.js';
import { appendEvaluatedCommandsTx } from './appendEvaluatedCommandsTx.js';
import { NodePushPageRequest, readNodePushPage } from './readNodePushPage.js';

/** Physical immutable evaluated history; the source Chain owns Archive routing and delivery progress. */
export class AggregateVersionArchive extends makeMigratableDORepo(
  DurableObject<Cloudflare.Env>,
  {
    repoType: 'AggregateVersionArchive',
    getSystemSpecHash: authoredReleaseRepoRuntime.getSystemSpecHash,
    get managedRuntime() {
      return authoredReleaseRepoRuntime.managedRuntime;
    },
    runInvocation: runWorkerInvocation,
    encodeRpcOutcome: makeWorkerRpcEnvelope,
    namespaceBinding: 'AGGREGATE_VERSION_ARCHIVE',
    migratableDORepoConfig: makeMigratableDORepoConfig({
      migrations: [],
      ...aggregateVersionArchiveName,
      dbConfig: aggregateVersionArchiveDbConfig,
    }),
  },
) {
  /*
   * AggregateVersionArchive stores one physical range. AggregateVersionChain
   * uses its last committed position to route a successor after capacity refusal.
   *
   * 1. Decode the publication page.
   * 2. Append the page in one transaction.
   * 3. Report a full Archive only after rollback.
   */
  async appendEvaluatedCommands(props: {
    commands: readonly IEvaluatedAggregateCommand[];
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>> {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        // 1 — Even a retry must carry complete evaluated commands so the Archive
        // can compare retained operations as well as results.
        const { commands } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            commands: Schema.Array(
              Schema.toType(EvaluatedAggregateCommandSchema),
            ),
          }),
        )(props, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'aggregate-version-archive-command-invalid',
            prefix: 'Invalid Archive publication',
          }),
        );
        if (
          commands.some(
            command =>
              command.aggregateName !== this.key.aggregateName ||
              command.aggregateId !== this.key.aggregateId,
          )
        ) {
          return yield* makeZerospinError(
            'aggregate-version-archive-owner-mismatch',
          );
        }
        if (commands.some(hasInvalidActorIdentity)) {
          return yield* makeZerospinError(
            'aggregate-submission-identity-invalid',
          );
        }
        yield* Effect.promise(this.activate);
        // 2 — Exact repeats leave retained rows untouched. A conflict rolls back this page.
        yield* appendEvaluatedCommandsTx(this.db, {
          commands,
          aggregateVersion: this.key.aggregateVersion,
          firstAggregateIndex: this.key.firstAggregateIndex,
        }).pipe(
          Effect.mapError(error =>
            // 3 — After rollback, only the durable end can identify the next Archive.
            error.code === 'aggregate-version-archive-full'
              ? makeZerospinError({
                  code: error.code,
                  extra: {
                    lastAggregateIndex: readAggregateArchiveTip(
                      aggregateVersionArchiveDbConfig,
                      this.db,
                      this.key.firstAggregateIndex,
                    ),
                  },
                })
              : error,
          ),
        );
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  /** Internal lookup. AggregateVersionChain supplies both published bounds. */
  async getNodePushPage(
    props: typeof NodePushPageRequest.Type,
  ): Promise<
    IRpcEnvelope<ReturnType<typeof readNodePushPage>, IZerospinErrorJson>
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.fn('AggregateVersionArchive.getNodePushPage')(
        { self: this },
        function* () {
          const request = yield* Schema.decodeUnknownEffect(
            NodePushPageRequest,
          )(props, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'aggregate-version-archive-read-failed',
              prefix: 'Invalid Node push page',
            }),
          );
          yield* Effect.promise(this.activate);
          return yield* Effect.try({
            try: () => readNodePushPage(this.db, request),
            catch: error =>
              ensureZerospinError({
                code: 'aggregate-version-archive-read-failed',
                error,
              }),
          });
        },
      )().pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async getEvaluatedCommand(props: {
    aggregateIndex: number;
  }): Promise<
    IRpcEnvelope<IEvaluatedAggregateCommand | null, IZerospinErrorJson>
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const { aggregateIndex } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            aggregateIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThan(0),
            ),
          }),
        )(props).pipe(
          mapParseError({
            code: 'aggregate-version-archive-read-failed',
            prefix: 'Invalid Archive checkpoint',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* Effect.try({
          try: () => {
            return readLocalAggregateHistoryCommand(
              aggregateVersionArchiveDbConfig,
              this.db,
              aggregateIndex,
            );
          },
          catch: cause =>
            makeZerospinError({
              code: 'aggregate-version-archive-read-failed',
              cause: prettyUnknownFailure(cause),
            }),
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }

  async getPage(props: {
    afterIndex: number;
    maxIndex?: number;
  }): Promise<
    IRpcEnvelope<
      { rows: readonly IEvaluatedAggregateCommand[]; lastIndex: number },
      IZerospinErrorJson
    >
  > {
    return authoredReleaseRepoRuntime.managedRuntime.runPromise(
      Effect.gen({ self: this }, function* () {
        const page = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            afterIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(0),
            ),
            maxIndex: Schema.optionalKey(
              Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            ),
          }),
        )(props).pipe(
          mapParseError({
            code: 'aggregate-version-archive-read-failed',
            prefix: 'Invalid Archive page',
          }),
        );
        yield* Effect.promise(this.activate);
        return yield* Effect.try({
          try: () => {
            const result = readLocalAggregateHistoryPage(
              aggregateVersionArchiveDbConfig,
              this.db,
              {
                ...page,
                afterIndex: Math.max(
                  page.afterIndex,
                  this.key.firstAggregateIndex - 1,
                ),
              },
              readAggregateArchiveTip(
                aggregateVersionArchiveDbConfig,
                this.db,
                this.key.firstAggregateIndex,
              ),
            );
            return {
              rows: result.rows.map(entry => entry.row),
              lastIndex: result.lastIndex,
            };
          },
          catch: cause =>
            makeZerospinError({
              code: 'aggregate-version-archive-read-failed',
              cause: prettyUnknownFailure(cause),
            }),
        });
      }).pipe(effect => makeWorkerRpcEnvelope(effect)),
    );
  }
}
