import type { IDb } from '@zerospin/core/drizzle/types';
import { systemWorkerStorageLayoutMismatch } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import { getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { aggregateAgentRepoDbConfig } from '../AggregateAgentRepo/aggregateAgentRepoDbConfig.js';
import { aggregateAgentRepoMigratableDORepoConfig } from '../AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.js';
import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';
import type { IRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { getServiceAgentRepo } from '../ServiceAgentRepo/getServiceAgentRepo.js';
import { serviceAgentRepoDbConfig } from '../ServiceAgentRepo/serviceAgentRepoDbConfig.js';
import { serviceAgentRepoMigratableDORepoConfig } from '../ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.js';

import { getAcceptedSystemSpec } from './getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from './systemRepoDbConfig.js';

const aggregateTables = Object.values(aggregateAgentRepoDbConfig.schema)
  .map(getTableName)
  .sort();
const serviceTables = Object.values(serviceAgentRepoDbConfig.schema)
  .map(getTableName)
  .sort();
const TableNames = Schema.fromJsonString(Schema.Array(Schema.String));

const checkAddress = Effect.fn('SystemRepo.checkAgentAddress')(function* <
  KEY extends { systemId: string },
>(props: { names: IRepoNameUtils<KEY>; name: string; systemId: string }) {
  const { names, name, systemId } = props;
  const key = yield* names.parseName(name);
  return key.systemId === systemId && (yield* names.makeName(key)) === name;
});

/**
 * An installation can outlive its selection. Inspect every registered Agent
 * before dropping any class or changing the catalog. The addressed Repo also
 * verifies its physical SQL and migration ledger under its startup gate.
 */
export const preflightAgentRegistrations = Effect.fn(
  'SystemRepo.preflightAgentRegistrations',
)(function* (props: { db: IDb; systemId: string }) {
  const { db, systemId } = props;
  if (
    !db.get(
      sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'repos'`,
    )
  ) {
    return [];
  }
  const rows = db.all<{
    repoType: string;
    repoName: string;
    tableNames: string;
  }>(sql`
    SELECT repoType, repoName, tableNames FROM repos
    WHERE repoType GLOB 'AggregateAgent*' OR repoType GLOB 'ServiceAgent*'
  `);
  for (const { repoType, repoName, tableNames } of rows) {
    const incompatible = () =>
      systemWorkerStorageLayoutMismatch(
        'SystemRepo',
        `incompatible registration for ${repoType} ${repoName}`,
      );
    if (repoType !== 'AggregateAgentRepo' && repoType !== 'ServiceAgentRepo') {
      return yield* incompatible();
    }
    const aggregate = repoType === 'AggregateAgentRepo';
    const address = { name: repoName, systemId };
    const compatible = aggregate
      ? checkAddress({
          ...address,
          names: aggregateAgentRepoMigratableDORepoConfig.nameUtils,
        })
      : checkAddress({
          ...address,
          names: serviceAgentRepoMigratableDORepoConfig.nameUtils,
        });
    if (!(yield* compatible.pipe(Effect.mapError(incompatible)))) {
      return yield* incompatible();
    }
    const registered = yield* Schema.decodeUnknownEffect(TableNames)(
      tableNames,
    ).pipe(Effect.mapError(incompatible));
    if (
      !isEqual(
        [...registered].sort(),
        aggregate ? aggregateTables : serviceTables,
      )
    ) {
      return yield* incompatible();
    }
  }
  return rows;
});

/**
 * Inspect the actual fixed schema, installation tables and ledger while the
 * selected namespace is still reachable. Cold inspection must never register
 * the child or call its startup hooks.
 */
export const preflightSelectedAgentStorage = Effect.fn(
  'SystemRepo.preflightSelectedAgentStorage',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  candidate: ISystemSpec | undefined;
  registrations: readonly { repoType: string; repoName: string }[];
}) {
  const { db, registrations, candidate } = props;
  if (!registrations.length) return;
  const spec = yield* getAcceptedSystemSpec({ db, selection: undefined });
  // A removed Agent can return to the same registered address.
  const selections = [spec, candidate];
  yield* Effect.forEach(
    registrations,
    ({ repoType, repoName }) =>
      Effect.gen(function* () {
        const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
        let preflight;
        if (repoType === 'AggregateAgentRepo') {
          const key =
            yield* aggregateAgentRepoMigratableDORepoConfig.nameUtils.parseName(
              repoName,
            );
          if (
            !selections.some(
              selection =>
                selection?.aggregateAgents[key.aggregateName]?.[key.agentName],
            )
          ) {
            return;
          }
          if (routing) preflight = () => routing.preflightAgentStorage(key);
          else {
            const repo = yield* getAggregateAgentRepo({ key });
            preflight = () => repo.preflightStorage();
          }
        } else {
          const key =
            yield* serviceAgentRepoMigratableDORepoConfig.nameUtils.parseName(
              repoName,
            );
          if (
            !selections.some(
              selection =>
                selection?.serviceAgents[key.serviceName]?.[key.agentName],
            )
          ) {
            return;
          }
          if (routing) preflight = () => routing.preflightAgentStorage(key);
          else {
            const repo = yield* getServiceAgentRepo({ key });
            preflight = () => repo.preflightStorage();
          }
        }
        // Only an answering Repo can confirm an incompatible hosted layout.
        // Dispatch and ledger read failures must stay retryable.
        const envelope = yield* Effect.promise(preflight);
        const success = yield* readRpcEnvelope(envelope).pipe(
          Effect.catch(error => {
            if (
              routing &&
              ![
                'db-schema-mismatch',
                'migratable-do-repo-storage-reset-required',
                'migratable-do-repo-history-invalid',
                'migratable-do-repo-migrations-invalid',
              ].includes(error.code)
            )
              return Effect.die(error);
            return Effect.fail(
              systemWorkerStorageLayoutMismatch(
                repoName,
                error.message ?? error.code,
              ),
            );
          }),
        );
        if (success !== undefined) {
          const detail = 'an invalid preflightStorage success value';
          if (routing) return yield* Effect.die(new Error(detail));
          return yield* systemWorkerStorageLayoutMismatch(repoName, detail);
        }
      }).pipe(
        Effect.catchDefect(error =>
          env.ZEROSPIN_HOSTED_INSTANCE_ROUTING
            ? Effect.die(error)
            : Effect.fail(
                systemWorkerStorageLayoutMismatch(repoName, String(error)),
              ),
        ),
      ),
    { discard: true, concurrency: 8 },
  );
});
