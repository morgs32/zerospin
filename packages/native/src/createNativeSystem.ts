import { getOperationLeaves } from '@zerospin/core/contracts/operationSchema';
import {
  makeDbConfig,
  makeResourceDbConfig,
} from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { provisionDbTables } from '@zerospin/core/drizzle/provisionDb/provisionDbTables';
import { validateDbSchema } from '@zerospin/core/drizzle/provisionDb/validateDbSchema';
import type {
  IDb,
  IDbConfig,
  ISqliteClient,
  ITx,
} from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { System } from '@zerospin/core/system/System';
import type { ISystem } from '@zerospin/core/system/types';
import { sha256 } from '@zerospin/core/utils/sha256';
import {
  makeAbbreviationIdSchema,
  makeTable,
  primitives,
} from '@zerospin/shapes';
import {
  admitDirectAggregateCommandTx,
  aggregateChainDbConfig,
  aggregateVersionRepoDbConfig,
  appendNativeEvaluatedCommandTx,
  compactAggregateHistory,
  decodeAggregateEvaluatedCommandRow,
  decodeAggregateHistoryCommand,
  materializeCommandTx,
  nativeAggregateArchiveDbConfig,
  readAdmittedAggregateCommand,
  recordOriginalCommandOutcomeTx,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { asc, eq, sql } from 'drizzle-orm';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { nativeSqliteExists, openNativeSqlite } from './openNativeSqlite.ts';

const { commandProgress, replaySubscribers } = aggregateChainDbConfig.schema;

// The catalog covers every Aggregate file, including Chains provisioned after startup.
// Version 3 adds independent execution outcome columns to origin-only storage.
const systemStorageVersion = 3;

const systemDbConfig = makeDbConfig({
  tables: {
    systemMetadata: makeTable({
      name: 'systemMetadata',
      shape: {
        singleton: primitives.integer({ primaryKey: true }),
        systemId: primitives.text(),
        systemName: primitives.text(),
        systemSpecHash: primitives.text(),
        aggregateName: primitives.text(),
        aggregateVersion: primitives.integer(),
      },
    }),
    aggregates: makeTable({
      name: 'aggregates',
      shape: {
        aggregateId: primitives.text({ primaryKey: true }),
        ready: primitives.integer(),
      },
    }),
  },
});

/** Create the catalog, identity and layout marker in one commit under the directory lease. */
const provisionCatalog = makeTx('NativeSystem.provisionCatalog')(function* (
  tx: ITx<typeof systemDbConfig>,
  metadata: typeof systemDbConfig.tables.systemMetadata.codec.Type,
) {
  yield* provisionDbTables(tx, { definition: systemDbConfig.definition });
  tx.insert(systemDbConfig.schema.systemMetadata)
    .values(yield* systemDbConfig.tables.systemMetadata.encodeRow(metadata))
    .run();
  tx.run(sql.raw(`PRAGMA user_version = ${systemStorageVersion}`));
});

type IOpenedDb<CONFIG extends IDbConfig> = {
  client: ISqliteClient;
  db: IDb<CONFIG>;
  empty: boolean;
};

type IAggregateRecoveryFailure = {
  aggregateId: string;
  commandId: string;
  aggregateIndex: number;
  message: string;
};

/** An admitted command blocked by an unavailable application service. */
class NativeAggregateServiceUnavailable extends Error {
  readonly failure: IAggregateRecoveryFailure;

  constructor(
    props: Omit<IAggregateRecoveryFailure, 'message'>,
    cause: unknown,
  ) {
    super(
      `Aggregate ${props.aggregateId} has a pending admitted command ${props.commandId}; its execution did not complete. The native host does not provide application services. ${String(cause)}`,
      { cause },
    );
    this.failure = { ...props, message: this.message };
  }
}

function isMissingService(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let current = cause;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (/^Service not found(?::|$)/u.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

function openDb<CONFIG extends IDbConfig>(
  name: string,
  config: CONFIG,
  readOnly = false,
): IOpenedDb<CONFIG> {
  const client = openNativeSqlite(name, { readOnly });
  try {
    const db = makeSqliteDrizzle(client, config);
    const tables = db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    );
    if (tables.length !== 0) {
      Effect.runSync(validateDbSchema(db, { definition: config.definition }));
    }
    return { client, db, empty: tables.length === 0 };
  } catch (error) {
    client.sqlite3.close(client.db);
    throw error;
  }
}

function closeDb(opened: IOpenedDb<IDbConfig>) {
  opened.client.sqlite3.close(opened.client.db);
}

/** Host one authored System with System-origin Aggregate commands. */
export function createNativeSystem(system: ISystem) {
  const systemSpec = makeSystemSpec({ system });
  const aggregateNames = Object.keys(system.aggregates);
  if (
    aggregateNames.length !== 1 ||
    Object.keys(system.services).length !== 0
  ) {
    throw new Error(
      'Native System requires exactly one Aggregate and no Services',
    );
  }
  const aggregateName = aggregateNames[0]!;
  const registry = system.aggregates[aggregateName]!;
  const [release, extraRelease] = Object.values(registry.releases);
  if (
    release === undefined ||
    extraRelease !== undefined ||
    Object.keys(release.actors).length !== 0 ||
    release.onEvaluatedCommand !== undefined ||
    Object.keys(release.external).length !== 0
  ) {
    throw new Error(
      'Native System requires one Aggregate release without Actors, evaluation hooks, or external contracts',
    );
  }
  const aggregateVersion = release.version;
  for (const contract of Object.values(release.contracts)) {
    if (
      contract.external !== undefined ||
      getOperationLeaves(contract.operations).some(
        operation => !('model' in operation),
      )
    ) {
      throw new Error(
        `System command ${contract.commandName} uses unsupported operations`,
      );
    }
  }
  const commands = Object.values(release.contracts).map(contract => ({
    name: contract.commandName,
    version: contract.version,
    payloadShape:
      systemSpec.aggregates[aggregateName]!.contractVersions[
        contract.commandName
      ]![contract.version]!.payloadShape,
  }));
  const inspection = {
    systemName: system.name,
    systemSpec,
    aggregateName,
    aggregateVersion,
    commands,
  };
  const resourcesConfig = makeResourceDbConfig({
    models: release.models,
    subscriptions: release.subscriptions,
    otherTables: aggregateVersionRepoDbConfig.tables,
  });
  let systemDb: IOpenedDb<typeof systemDbConfig> | undefined;
  const aggregates = new Map<
    string,
    {
      chain: IOpenedDb<typeof aggregateChainDbConfig>;
      repo: IOpenedDb<typeof resourcesConfig>;
      archive: IOpenedDb<typeof nativeAggregateArchiveDbConfig>;
    }
  >();
  let systemId: string | undefined;
  let disposed = false;

  // Authored callbacks carry dynamic service requirements; only System is provided.
  // Any other required service fails execution rather than receiving an invented one.
  const context = Context.makeUnsafe<unknown>(
    Context.make(System, system).mapUnsafe,
  );
  const run = Effect.runSyncWith(context);

  function closeAggregate(
    value: typeof aggregates extends Map<string, infer V> ? V : never,
  ) {
    closeDb(value.archive);
    closeDb(value.repo);
    closeDb(value.chain);
  }

  function preflightAggregate(aggregateId: string, ready: number) {
    if (ready !== 0 && ready !== 1) {
      throw new Error('Native System Aggregate registration is invalid');
    }
    const suffix = sha256(aggregateId);
    const check = <CONFIG extends IDbConfig>(name: string, config: CONFIG) => {
      if (!nativeSqliteExists(name)) {
        if (ready === 1) {
          throw new Error('Native System Aggregate storage is missing');
        }
        return;
      }
      const opened = openDb(name, config, true);
      try {
        if (ready === 1 && opened.empty) {
          throw new Error('Native System Aggregate storage is incomplete');
        }
      } finally {
        closeDb(opened);
      }
    };
    check(`chain_${suffix}`, aggregateChainDbConfig);
    check(`resource_${suffix}`, resourcesConfig);
    check(`history_${suffix}`, nativeAggregateArchiveDbConfig);
  }

  function validateRetainedIdentity(
    db: IDb<typeof systemDbConfig>,
    id: string,
  ) {
    const version = db.values<[number]>(sql`PRAGMA user_version`)[0]?.[0];
    if (version !== systemStorageVersion) {
      throw new Error('Native System command storage is incompatible');
    }
    const rows = db.select().from(systemDbConfig.schema.systemMetadata).all();
    const retained = rows[0];
    if (
      rows.length !== 1 ||
      retained === undefined ||
      retained.singleton !== 1 ||
      retained.systemId !== id ||
      retained.systemName !== system.name ||
      retained.systemSpecHash !== systemSpec.hash ||
      retained.aggregateName !== aggregateName ||
      retained.aggregateVersion !== aggregateVersion
    ) {
      throw new Error(
        'Native System storage identity or declarations are incompatible',
      );
    }
  }

  function openAggregate(aggregateId: string) {
    if (!aggregateId) throw new Error('Aggregate ID must not be empty');
    if (systemDb === undefined || systemId === undefined || disposed) {
      throw new Error('System is not initialized');
    }
    const existing = aggregates.get(aggregateId);
    if (existing !== undefined) return existing;
    const previous = systemDb.db
      .select()
      .from(systemDbConfig.schema.aggregates)
      .where(eq(systemDbConfig.schema.aggregates.aggregateId, aggregateId))
      .get();
    const suffix = sha256(aggregateId);
    const opened: IOpenedDb<IDbConfig>[] = [];
    try {
      const chain = openDb(`chain_${suffix}`, aggregateChainDbConfig);
      opened.push(chain);
      const repo = openDb(`resource_${suffix}`, resourcesConfig);
      opened.push(repo);
      const archive = openDb(
        `history_${suffix}`,
        nativeAggregateArchiveDbConfig,
      );
      opened.push(archive);
      if (
        previous?.ready === 1 &&
        (chain.empty || repo.empty || archive.empty)
      ) {
        throw new Error('Native System Aggregate storage is incomplete');
      }
      if (
        previous === undefined &&
        (!chain.empty || !repo.empty || !archive.empty)
      ) {
        throw new Error(
          'Native System Aggregate storage has no registered identity',
        );
      }
      if (previous === undefined) {
        systemDb.db
          .insert(systemDbConfig.schema.aggregates)
          .values({ aggregateId, ready: 0 })
          .run();
      }
      Effect.runSync(
        provisionDb({
          db: chain.db,
          definition: aggregateChainDbConfig.definition,
        }),
      );
      Effect.runSync(
        provisionDb({ db: repo.db, definition: resourcesConfig.definition }),
      );
      Effect.runSync(
        provisionDb({
          db: archive.db,
          definition: nativeAggregateArchiveDbConfig.definition,
        }),
      );
      chain.db.transaction(tx => {
        tx.insert(commandProgress)
          .values({
            singleton: 1,
            aggregateName,
            admittedThroughIndex: 0,
            finalizedThroughIndex: 0,
            compactedThroughIndex: 0,
          })
          .onConflictDoNothing()
          .run();
        tx.insert(replaySubscribers)
          .values({
            aggregateVersion,
            initializationThroughIndex: 0,
            acknowledgedAggregateIndex: 0,
          })
          .onConflictDoNothing()
          .run();
      });
      systemDb.db
        .update(systemDbConfig.schema.aggregates)
        .set({ ready: 1 })
        .where(eq(systemDbConfig.schema.aggregates.aggregateId, aggregateId))
        .run();
      const value = { chain, repo, archive };
      aggregates.set(aggregateId, value);
      return value;
    } catch (error) {
      for (const value of opened.reverse()) closeDb(value);
      throw error;
    }
  }

  /*
   * Finish admitted work for this Aggregate before serving new commands.
   * Chain, resources and Archive have separate SQLite commits.
   * 1. Resume ordered execution from the Repo outbox or an unexecuted input.
   * 2. Retain the original outcome and publish evaluated history.
   * 3. Advance compaction before deleting the pending publication.
   * 4. Reconcile deliveries left behind by a crash after compaction.
   */
  function drain(aggregateId: string) {
    const value = openAggregate(aggregateId);
    const { chain, repo, archive } = value;
    const key = {
      systemId: systemId!,
      aggregateName,
      aggregateId,
      aggregateVersion,
    };

    // 1 — A pending publication proves the model transaction committed.
    // Re-evaluating it could apply a successful operation twice.
    const admittedRows = chain.db
      .select()
      .from(aggregateChainDbConfig.schema.commands)
      .orderBy(asc(aggregateChainDbConfig.schema.commands.aggregateIndex))
      .all();
    for (const stored of admittedRows) {
      const admittedCommand = readAdmittedAggregateCommand(stored, key);
      // Native Systems have no Service publisher to verify a subscription against.
      if (admittedCommand.origin === 'subscription') {
        throw new Error('Native System cannot apply a subscription update');
      }
      let pending = repo.db
        .select()
        .from(aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox)
        .where(
          eq(
            aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox
              .aggregateIndex,
            admittedCommand.aggregateIndex,
          ),
        )
        .get();
      if (pending === undefined && admittedCommand.outcome === null) {
        try {
          run(
            materializeCommandTx(repo.db, {
              row: admittedCommand,
              // Native recovery drains admitted commands synchronously on open.
              commitWithRecovery: transaction => transaction,
              aggregateRelease: release!,
              key,
              mode: 'original',
            }),
          );
        } catch (cause) {
          if (!isMissingService(cause)) throw cause;
          throw new NativeAggregateServiceUnavailable(
            {
              aggregateId,
              commandId: admittedCommand.id,
              aggregateIndex: admittedCommand.aggregateIndex,
            },
            cause,
          );
        }
        pending = repo.db
          .select()
          .from(aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox)
          .where(
            eq(
              aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox
                .aggregateIndex,
              admittedCommand.aggregateIndex,
            ),
          )
          .get();
      }
      if (pending === undefined) {
        throw new Error('Native System evaluated command is missing');
      }
      const evaluatedCommand = Effect.runSync(
        aggregateVersionRepoDbConfig.tables.aggregateVersionChainOutbox
          .decodeRow(pending)
          .pipe(Effect.flatMap(decodeAggregateEvaluatedCommandRow)),
      );
      if (
        evaluatedCommand.operations.some(
          operation =>
            operation.operationName === 'command' ||
            operation.operationName === 'external',
        )
      ) {
        throw new Error(
          'Native System command emitted an unsupported operation',
        );
      }

      // 2 — If Archive append fails the Repo still owns a complete retry.
      recordOriginalCommandOutcomeTx(
        chain.db,
        [evaluatedCommand.aggregateIndex],
        [evaluatedCommand],
        key,
      );
      appendNativeEvaluatedCommandTx(archive.db, evaluatedCommand);

      // 3 — Only archived positions can advance the subscriber and free Chain space.
      chain.db.transaction(tx => {
        tx.update(replaySubscribers)
          .set({ acknowledgedAggregateIndex: evaluatedCommand.aggregateIndex })
          .where(eq(replaySubscribers.aggregateVersion, aggregateVersion))
          .run();
        compactAggregateHistory(tx, [aggregateVersion]);
      });
      repo.db
        .delete(aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox)
        .where(
          eq(
            aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox
              .aggregateIndex,
            evaluatedCommand.aggregateIndex,
          ),
        )
        .run();
    }

    // 4 — Require both compaction progress and a matching Archive append
    // before removing a publication whose admitted input is no longer local.
    const pendingRows = repo.db
      .select()
      .from(aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox)
      .all();
    for (const pending of pendingRows) {
      const evaluatedCommand = Effect.runSync(
        aggregateVersionRepoDbConfig.tables.aggregateVersionChainOutbox
          .decodeRow(pending)
          .pipe(Effect.flatMap(decodeAggregateEvaluatedCommandRow)),
      );
      const progress = chain.db
        .select()
        .from(commandProgress)
        .where(eq(commandProgress.singleton, 1))
        .get();
      if (
        progress === undefined ||
        progress.compactedThroughIndex < evaluatedCommand.aggregateIndex
      ) {
        throw new Error('Native System publication progress is inconsistent');
      }
      appendNativeEvaluatedCommandTx(archive.db, evaluatedCommand);
      repo.db
        .delete(aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox)
        .where(
          eq(
            aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox
              .aggregateIndex,
            evaluatedCommand.aggregateIndex,
          ),
        )
        .run();
    }
  }

  return {
    inspect: () => inspection,

    /*
     * SystemRuntime calls initialize for preflight and again on the serving store.
     * 1. Check every registered Aggregate before opening the System for writes.
     * 2. Provision and verify the installation identity.
     * 3. Recover each Aggregate independently or close the partial acquisition.
     */
    initialize(props: { systemId: string; requireExistingStorage: boolean }) {
      if (disposed || systemDb !== undefined) {
        throw new Error('System cannot be initialized twice');
      }
      Schema.decodeUnknownSync(makeAbbreviationIdSchema('sys'))(props.systemId);

      // 1 — A missing file on an already provisioned Aggregate is not a new store.
      const exists = nativeSqliteExists('native_system');
      if (props.requireExistingStorage && !exists) {
        throw new Error('Native System storage is missing');
      }
      if (exists) {
        const retainedDb = openDb('native_system', systemDbConfig, true);
        try {
          if (retainedDb.empty) {
            throw new Error('Native System metadata is missing');
          }
          validateRetainedIdentity(retainedDb.db, props.systemId);
          for (const row of retainedDb.db
            .select()
            .from(systemDbConfig.schema.aggregates)
            .all()) {
            preflightAggregate(row.aggregateId, row.ready);
          }
        } finally {
          closeDb(retainedDb);
        }
      }

      // 2 — Bind the SystemSpec and release so a different bundle cannot silently
      // reuse the same installation with changed declarations.
      const opened = openDb('native_system', systemDbConfig);
      try {
        if (props.requireExistingStorage && opened.empty) {
          throw new Error('Native System storage is missing');
        }
        if (opened.empty) {
          Effect.runSync(
            provisionCatalog(opened.db, {
              singleton: 1,
              systemId: props.systemId,
              systemName: system.name,
              systemSpecHash: systemSpec.hash,
              aggregateName,
              aggregateVersion,
            }),
          );
        } else {
          validateRetainedIdentity(opened.db, props.systemId);
        }
        systemDb = opened;
        systemId = props.systemId;

        // 3 — A missing application service blocks this Aggregate's next admission.
        // Other Aggregate IDs can still drain their commands.
        const recoveryFailures: IAggregateRecoveryFailure[] = [];
        for (const row of opened.db
          .select()
          .from(systemDbConfig.schema.aggregates)
          .all()) {
          try {
            drain(row.aggregateId);
          } catch (error) {
            if (!(error instanceof NativeAggregateServiceUnavailable)) {
              throw error;
            }
            recoveryFailures.push(error.failure);
          }
        }
        return { ...inspection, recoveryFailures };
      } catch (error) {
        for (const value of aggregates.values()) closeAggregate(value);
        aggregates.clear();
        systemDb = undefined;
        systemId = undefined;
        closeDb(opened);
        throw error;
      }
    },

    /*
     * Run a System-granted command and return evidence from the local Archive.
     * 1. Finish earlier work under the requested Aggregate ID.
     * 2. Admit at the next Chain position and drain publication.
     * 3. Pair the retained outcome with the current committed resources.
     */
    execute(props: {
      aggregateId: string;
      commandName: string;
      payload: unknown;
    }) {
      // 1 — An unresolved predecessor must block admission of another command.
      const contract = release!.contracts[props.commandName];
      if (
        !Object.hasOwn(release!.contracts, props.commandName) ||
        contract === undefined
      ) {
        throw new Error('Command is not granted to the System');
      }
      const value = openAggregate(props.aggregateId);
      drain(props.aggregateId);
      const key = {
        systemId: systemId!,
        aggregateName,
        aggregateId: props.aggregateId,
      };

      // 2 — Once admission commits a later initialization can finish execution.
      const admittedCommand = run(
        admitDirectAggregateCommandTx(value.chain.db, {
          key,
          systemSpec,
          command: {
            origin: 'direct',
            aggregateName,
            aggregateId: props.aggregateId,
            aggregateVersion,
            commandName: props.commandName,
            contractVersion: contract.version,
            payload: JSON.stringify(props.payload),
          },
        }),
      );
      drain(props.aggregateId);

      // 3 — A completed drain may already have compacted the admitted command.
      const archived = value.archive.db
        .select()
        .from(nativeAggregateArchiveDbConfig.schema.commands)
        .where(
          eq(
            nativeAggregateArchiveDbConfig.schema.commands.aggregateIndex,
            admittedCommand.aggregateIndex,
          ),
        )
        .get();
      if (archived === undefined) {
        throw new Error('Native System outcome was not retained');
      }
      const evaluatedCommand = decodeAggregateHistoryCommand(
        nativeAggregateArchiveDbConfig,
        archived,
      );
      return {
        admittedCommand,
        outcome: evaluatedCommand.outcome,
        resources: snapshotResources(value.repo.db),
      };
    },
    snapshot(props: { aggregateId: string }) {
      const value = openAggregate(props.aggregateId);
      let recoveryFailure: IAggregateRecoveryFailure | null = null;
      try {
        drain(props.aggregateId);
      } catch (error) {
        if (!(error instanceof NativeAggregateServiceUnavailable)) {
          throw error;
        }
        recoveryFailure = error.failure;
      }
      return { resources: snapshotResources(value.repo.db), recoveryFailure };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const value of aggregates.values()) closeAggregate(value);
      aggregates.clear();
      if (systemDb !== undefined) closeDb(systemDb);
      systemDb = undefined;
      systemId = undefined;
    },
  };

  function snapshotResources(db: IDb<typeof resourcesConfig>) {
    return mapValues(visibleModels(release!), model =>
      db
        .select()
        .from(model.drizzleSchema)
        .all()
        .map(row => makeResourceFromEncodedRow(row, model)),
    );
  }
}
