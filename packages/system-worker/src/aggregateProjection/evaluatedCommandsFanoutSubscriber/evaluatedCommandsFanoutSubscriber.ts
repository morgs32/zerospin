import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import type { RpcTarget } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import type * as ManagedRuntime from 'effect/ManagedRuntime';

import type { IAggregateActorVersionKey } from '../../AggregateActorExposedArchive/aggregateActorArchive.js';
import type { AggregateVersionChain } from '../../AggregateVersionChain/AggregateVersionChain.js';
import type { IEvaluatedAggregateCommand } from '../../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IFanoutDelivery } from '../../makeFanoutQueue/makeFanoutQueue.js';
import { makeFanoutSubscriber } from '../../makeFanoutSubscriber/makeFanoutSubscriber.js';
import { getLocalAggregateVersionChain } from '../../ownerOperations/releaseRepoNamespaces.js';
import type { IWorkerRpcEncoder } from '../../runWorkerInvocation/runWorkerInvocation.js';
import { aggregateProjectionDbConfig } from '../aggregateProjectionDbConfig.js';

const methodName = 'AggregateProjection.evaluatedCommandsFanoutSubscriber';

/** Bind the source identity, actual durable cursor, and owner's receiving procedure. */
export function evaluatedCommandsFanoutSubscriber<E, R>(props: {
  db: IDb;
  key: IAggregateActorVersionKey;
  sourceKey: Parameters<typeof AggregateVersionChain.getRepo>[0]['key'];
  RpcTarget: typeof RpcTarget;
  managedRuntime: ManagedRuntime.ManagedRuntime<NoInfer<R>, unknown>;
  encodeRpcOutcome: IWorkerRpcEncoder;
  receive: (
    delivery: IFanoutDelivery<IEvaluatedAggregateCommand>,
    source: 'pull' | 'push',
  ) => Effect.Effect<void, E, R>;
}) {
  const {
    sourceKey,
    key,
    db,
    RpcTarget: RpcTargetClass,
    managedRuntime,
    encodeRpcOutcome,
    receive,
  } = props;

  return makeFn(methodName)(function* () {
    if (
      sourceKey.systemId !== key.systemId ||
      sourceKey.aggregateId !== key.aggregateId ||
      sourceKey.aggregateName !== key.aggregateName ||
      sourceKey.aggregateVersion !== key.aggregateVersion
    ) {
      return yield* makeZerospinError({
        code: 'fanout-source-key-mismatch',
        message:
          'Aggregate source does not match the bound aggregate projection',
      });
    }
    const common = {
      RpcTarget: RpcTargetClass,
      managedRuntime,
      encodeRpcOutcome,
      sourceKey,
      getCurrentIndex: () =>
        db
          .select()
          .from(aggregateProjectionDbConfig.schema.materializationHead)
          .where(
            eq(
              aggregateProjectionDbConfig.schema.materializationHead
                .singletonId,
              1,
            ),
          )
          .get()?.aggregateIndex ?? 0,
      receive,
    };
    return makeFanoutSubscriber({
      ...common,
      name: 'actorVersionRepoFanout',
      key,
      getRepo: acquisition =>
        getLocalAggregateVersionChain(acquisition).pipe(
          Effect.map(repo => ({
            actorVersionRepoFanout: repo.actorVersionRepoFanout,
          })),
        ),
    });
  })();
}

Object.defineProperty(evaluatedCommandsFanoutSubscriber, 'name', {
  value: methodName,
});
