import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { validateContractModels } from '@zerospin/core/declaration/validateActorContracts';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import { bindProjection } from '../projection/actorProjection.js';

import { aggregateSessionChainDbConfig } from './aggregateSessionChainDbConfig.js';
import { AggregateActorSessionConnectionStateSchema } from './connectionState.js';

/** Validate the attachment, then read the retained capabilities for this Actor connection. */
export const readAggregateConnectionCapabilities = Effect.fn(
  'AggregateSessionChain.readAggregateConnectionCapabilities',
)(function* (props: {
  db: IDb;
  key: Extract<IAggregateProjectionKey, { actorName: string }>;
  connectionId: string;
  admission: unknown;
}) {
  const { db, key, connectionId, admission: inputAdmission } = props;
  const decoded = yield* Schema.decodeUnknownEffect(
    Schema.toType(AggregateActorSessionConnectionStateSchema),
  )(inputAdmission, { onExcessProperty: 'error' }).pipe(Effect.result);
  if (decoded._tag === 'Failure') return null;
  const admission = decoded.success;
  if (
    admission.aggregateId !== key.aggregateId ||
    admission.aggregateName !== key.aggregateName ||
    admission.aggregateVersion !== key.aggregateVersion
  ) {
    return null;
  }
  return yield* Effect.gen(function* () {
    if (
      !('claims' in admission) ||
      ('nodeId' in admission &&
        admission.issuedNodeId !== null &&
        admission.nodeId !== admission.issuedNodeId)
    ) {
      return null;
    }
    const system = yield* System;
    const registry = Object.hasOwn(system.aggregates, key.aggregateName)
      ? system.aggregates[key.aggregateName]
      : undefined;
    const release =
      registry !== undefined &&
      Object.hasOwn(registry.releases, key.aggregateVersion)
        ? registry.releases[key.aggregateVersion]
        : undefined;
    if (release === undefined) return null;
    const actor = yield* resolveAggregateActorVersion(
      { [key.aggregateVersion]: release },
      key,
    );
    if (!actor.claimsSchema || !actor.session) return null;
    const { exposedModels } = actor.session;
    const claims = yield* Schema.decodeUnknownEffect(AggregateActorFactsSchema)(
      admission.claims,
    );
    yield* Schema.decodeUnknownEffect(actor.claimsSchema)(claims, {
      onExcessProperty: 'error',
    });
    if (
      !isEqual(claims.projection, key.projection) ||
      !isEqual(
        yield* bindProjection({ actor, identity: claims.identity }),
        key.projection,
      ) ||
      claims.aggregateId !== key.aggregateId
    ) {
      return null;
    }
    const table = aggregateSessionChainDbConfig.schema.connectionLocks;
    const retained = db
      .select()
      .from(table)
      .where(eq(table.connectionId, connectionId))
      .get();
    if (retained === undefined) return null;
    const capabilities =
      yield* aggregateSessionChainDbConfig.tables.connectionLocks.decodeRow(
        retained,
      );
    if (
      new Set(capabilities.modelNames).size !==
        capabilities.modelNames.length ||
      capabilities.modelNames.some(
        modelName => !Object.hasOwn(exposedModels, modelName),
      )
    ) {
      return null;
    }
    const models = pick(exposedModels, capabilities.modelNames);
    const contractsAvailable = Object.values(
      mapValues(capabilities.contractVersions, (version, contractName) => {
        const contract = Object.hasOwn(actor.contracts, contractName)
          ? actor.contracts[contractName]
          : undefined;
        if (contract) {
          validateContractModels({
            entry: contract,
            models,
            context: 'Aggregate connection',
          });
        }
        return (
          contract !== undefined &&
          contract.external === undefined &&
          contract.version === version
        );
      }),
    ).every(Boolean);
    if (!contractsAvailable) return null;
    return {
      modelNames: capabilities.modelNames,
      contractVersions: capabilities.contractVersions,
    };
  }).pipe(Effect.catchCause(() => Effect.succeed(null)));
});
