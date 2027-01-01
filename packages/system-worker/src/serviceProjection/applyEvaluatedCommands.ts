import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import * as Effect from 'effect/Effect';

import type { IServiceActorVersionKey } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';

import { applyEvaluatedCommandsTx } from './applyEvaluatedCommandsTx.js';

/** Resolve the receiving release before one synchronous projection page commit. */
export const applyEvaluatedCommands = Effect.fn(
  'ServiceProjection.applyEvaluatedCommands',
)(function* (props: {
  rows: readonly IEvaluatedServiceCommand[];
  db: IDb;
  key: IServiceActorVersionKey;
}) {
  const { key, db, rows } = props;
  const system = yield* System;
  const serviceRelease = yield* getByKeyOrThrow({
    record: system.services[key.serviceName]?.releases ?? {},
    key: key.serviceVersion,
    recordKind: 'service versions',
  });
  yield* applyEvaluatedCommandsTx(db, {
    rows,
    key,
    serviceRelease,
  });
});
