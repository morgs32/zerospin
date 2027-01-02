import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, eq, gt, lt } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import {
  aggregateActorOwnerNameRange,
  aggregateActorVersionRepoNameUtils,
} from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  serviceActorOwnerNameRange,
  serviceActorVersionRepoNameUtils,
} from '../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import {
  readCurrentSystemSpecHash,
  requireCurrentSystemSpec,
} from '../requireAcceptedSystemSpec.js';
import { isReleaseClosed } from '../retireRelease/retiredRelease.js';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
  type IOwnerInitialization,
} from '../systemRepoDbConfig.js';

export const SCHEDULER_ACTIVATION_KEY = 'scheduler-activation';

const actorPageSize = 100;

interface ISchedulerCursor {
  dispatcherIndex: number;
  aggregateId: string | null;
  afterActorName: string | null;
}

interface ISchedulerPage {
  actorNames: readonly string[];
  aggregateId: string | null;
  next: ISchedulerCursor;
}

interface ISchedulerActivation {
  attemptKey: string;
  cursor: ISchedulerCursor;
  page: ISchedulerPage | null;
}

export function readSchedulerActivation(kv: SyncKvStorage, attemptKey: string) {
  const activation = kv.get<ISchedulerActivation>(SCHEDULER_ACTIVATION_KEY);
  return activation?.attemptKey === attemptKey ? activation : undefined;
}

function firstOwner(dispatcherIndex: number): ISchedulerCursor {
  return { dispatcherIndex, aggregateId: null, afterActorName: null };
}

function selectedDispatchers(system: ISystemSpec): IOwnerRelease[] {
  const dispatchers: IOwnerRelease[] = [];
  for (const aggregateName of Object.keys(system.aggregates).sort()) {
    const aggregateVersion =
      system.aggregates[aggregateName]?.scheduleDispatcher;
    if (aggregateVersion !== undefined) {
      dispatchers.push({ aggregateName, aggregateVersion });
    }
  }
  for (const serviceName of Object.keys(system.services).sort()) {
    const serviceVersion = system.services[serviceName]?.scheduleDispatcher;
    if (serviceVersion !== undefined) {
      dispatchers.push({ serviceName, serviceVersion });
    }
  }
  return dispatchers;
}

function nextAggregateId(
  db: IDb<typeof systemRepoDbConfig>,
  aggregateName: string,
  afterId: string | null,
) {
  const { aggregates } = systemRepoDbConfig.schema;
  return db
    .select({ aggregateId: aggregates.aggregateId })
    .from(aggregates)
    .where(
      and(
        eq(aggregates.aggregateName, aggregateName),
        afterId === null ? undefined : gt(aggregates.aggregateId, afterId),
      ),
    )
    .orderBy(asc(aggregates.aggregateId))
    .limit(1)
    .get()?.aggregateId;
}

function readActorPage(
  db: IDb<typeof systemRepoDbConfig>,
  repoType: 'AggregateActorVersionRepo' | 'ServiceActorVersionRepo',
  range: { after: string; before: string },
  afterActorName: string | null,
) {
  const { repos } = systemRepoDbConfig.schema;
  return db
    .select({ name: repos.repoName })
    .from(repos)
    .where(
      and(
        eq(repos.repoType, repoType),
        gt(repos.repoName, afterActorName ?? range.after),
        lt(repos.repoName, range.before),
      ),
    )
    .orderBy(asc(repos.repoName))
    .limit(actorPageSize + 1)
    .all()
    .map(row => row.name);
}

const selectPage = Effect.fn('SystemRepo.selectSchedulerPage')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    systemId: string;
    release: IOwnerRelease;
    cursor: ISchedulerCursor;
  }) {
    const { db, systemId, release, cursor } = props;
    let aggregateId: string | null = null;
    let names: string[];
    if ('aggregateName' in release) {
      const id =
        cursor.afterActorName !== null
          ? cursor.aggregateId
          : nextAggregateId(db, release.aggregateName, cursor.aggregateId);
      if (id === undefined || id === null) return null;
      aggregateId = id;
      const range = yield* aggregateActorOwnerNameRange({
        systemId,
        ...release,
        aggregateId,
      });
      names = readActorPage(
        db,
        'AggregateActorVersionRepo',
        range,
        cursor.afterActorName,
      );
    } else {
      const range = yield* serviceActorOwnerNameRange({
        systemId,
        ...release,
      });
      names = readActorPage(
        db,
        'ServiceActorVersionRepo',
        range,
        cursor.afterActorName,
      );
    }

    const actorNames = names.slice(0, actorPageSize);
    const lastName =
      names.length > actorPageSize ? actorNames.at(-1) : undefined;
    const next =
      lastName !== undefined
        ? {
            dispatcherIndex: cursor.dispatcherIndex,
            aggregateId,
            afterActorName: lastName,
          }
        : aggregateId !== null
          ? {
              dispatcherIndex: cursor.dispatcherIndex,
              aggregateId,
              afterActorName: null,
            }
          : firstOwner(cursor.dispatcherIndex + 1);
    return { actorNames, aggregateId, next } satisfies ISchedulerPage;
  },
);

const commitSchedulerCheckpoint = makeTx(
  'SystemRepo.commitSchedulerCheckpoint',
)(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  props: {
    kv: SyncKvStorage;
    pending: IOwnerInitialization;
    activation: ISchedulerActivation;
  },
) {
  const { kv, pending, activation } = props;
  yield* requireCurrentSystemSpec(tx, pending.hash);
  if (!isEqual(kv.get(PENDING_OWNER_INITIALIZATION), pending)) {
    return yield* makeZerospinError('system-spec-not-accepted');
  }
  kv.put(SCHEDULER_ACTIVATION_KEY, activation);
});

/** The owner startup attempt remains pending until the final page is acknowledged. */
export const activateScheduling = Effect.fn('SystemRepo.activateScheduling')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    kv: SyncKvStorage;
    system: ISystemSpec;
    systemId: string;
    pending: IOwnerInitialization;
    attemptKey: string;
  }) {
    const { db, kv, system, systemId, pending, attemptKey } = props;
    const dispatchers = selectedDispatchers(system);
    if (dispatchers.length === 0) return;

    const isCurrent = () =>
      readCurrentSystemSpecHash(db) === system.hash &&
      isEqual(kv.get(PENDING_OWNER_INITIALIZATION), pending);

    const commit = (activation: ISchedulerActivation) =>
      commitSchedulerCheckpoint(db, { kv, pending, activation });

    let activation = readSchedulerActivation(kv, attemptKey);
    if (!activation) {
      activation = { attemptKey, cursor: firstOwner(0), page: null };
      yield* commit(activation);
    }

    for (
      let release = dispatchers[activation.cursor.dispatcherIndex];
      release;
      release = dispatchers[activation.cursor.dispatcherIndex]
    ) {
      const cursor: ISchedulerCursor = activation.cursor;
      const page: ISchedulerPage | null = isReleaseClosed(kv, release)
        ? null
        : (activation.page ??
          (yield* selectPage({ db, systemId, release, cursor })));
      if (!page) {
        activation = {
          attemptKey,
          cursor: firstOwner(cursor.dispatcherIndex + 1),
          page: null,
        };
        yield* commit(activation);
        continue;
      }

      // Persist page membership before crossing the RPC boundary. New Actors
      // can register while it is in flight and arm schedule recovery on commit.
      if (!activation.page) {
        activation = { ...activation, page };
        yield* commit(activation);
      }

      if ('aggregateName' in release) {
        if (page.aggregateId === null) {
          return yield* makeZerospinError('aggregate-registration-invalid');
        }
        const key = { systemId, ...release, aggregateId: page.aggregateId };
        const actors = yield* Effect.forEach(
          page.actorNames,
          aggregateActorVersionRepoNameUtils.parseName,
        );
        const repo = yield* getAggregateVersionRepo({ key });
        if (!isCurrent()) {
          return yield* makeZerospinError('system-spec-not-accepted');
        }
        yield* Effect.promise(() => repo.activateScheduling(actors)).pipe(
          Effect.flatMap(readRpcEnvelope),
        );
      } else {
        const key = { systemId, ...release };
        const actors = yield* Effect.forEach(
          page.actorNames,
          serviceActorVersionRepoNameUtils.parseName,
        );
        const repo = yield* getServiceVersionRepo({ key });
        if (!isCurrent()) {
          return yield* makeZerospinError('system-spec-not-accepted');
        }
        yield* Effect.promise(() => repo.activateScheduling(actors)).pipe(
          Effect.flatMap(readRpcEnvelope),
        );
      }

      // A transport failure leaves the page intact. The exact attempt guard
      // protects the cursor and owner startup marker of a newer attempt.
      activation = { attemptKey, cursor: page.next, page: null };
      yield* commit(activation);
    }
  },
);
