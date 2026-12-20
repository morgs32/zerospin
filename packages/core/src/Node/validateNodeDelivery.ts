import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { ISessionId } from '../aggregateSession/types.ts';

import type { IAggregateNodeDelivery, IServiceNodeDelivery } from './types.ts';

type IDelivery = IAggregateNodeDelivery | IServiceNodeDelivery;

// Generation belongs to a single attachment. Persist only the Session checkpoint.
export type IInstalledNodeView<DELIVERY extends IDelivery> = Readonly<{
  generation: number;
  sessionId: ISessionId;
  identity: DELIVERY['identity'];
  nodeId: string;
  sessionKey: string;
  afterNodeIndex: number;
  pushIndex: number;
  outcomeIndex: number;
  admittedThroughPushIndex: number;
}>;

export const validateNodeDelivery = Effect.fn('validateNodeDelivery')(
  function* <DELIVERY extends IDelivery>(props: {
    delivery: DELIVERY;
    installed: IInstalledNodeView<DELIVERY> | undefined;
    sessionId: ISessionId;
    afterNodeIndex: number | undefined;
    discardPending: boolean;
    replaceCheckpoint: boolean;
  }) {
    const {
      delivery,
      installed,
      sessionId,
      afterNodeIndex,
      discardPending,
      replaceCheckpoint,
    } = props;
    const {
      identity,
      metadata,
      generation,
      nodeIndex,
      pushIndex,
      outcomeIndex,
    } = delivery;
    const { nodeId, sessionKey, admittedThroughPushIndex } = metadata;
    if (
      !nodeId ||
      !sessionKey ||
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      (installed &&
        (installed.sessionId !== sessionId ||
          !isEqual(installed.identity, identity) ||
          installed.sessionKey !== sessionKey ||
          (!discardPending && installed.nodeId !== nodeId) ||
          generation < installed.generation ||
          (delivery._tag === 'Delta' && generation !== installed.generation)))
    ) {
      return yield* makeZerospinError('session-snapshot-identity-conflict');
    }
    if (
      ![nodeIndex, pushIndex, outcomeIndex, admittedThroughPushIndex].every(
        index => Number.isSafeInteger(index) && index >= 0,
      ) ||
      pushIndex > nodeIndex ||
      outcomeIndex > pushIndex ||
      admittedThroughPushIndex > pushIndex ||
      (delivery._tag === 'Delta' &&
        (discardPending ||
          replaceCheckpoint ||
          !Number.isSafeInteger(delivery.afterNodeIndex) ||
          delivery.afterNodeIndex < 0 ||
          delivery.afterNodeIndex > nodeIndex ||
          (delivery.afterNodeIndex === nodeIndex &&
            (delivery.delta.upserted.length > 0 ||
              delivery.delta.deleted.length > 0))))
    ) {
      return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
    }
    if (
      delivery._tag === 'Delta' &&
      (!installed ||
        installed.afterNodeIndex !== delivery.afterNodeIndex ||
        afterNodeIndex !== delivery.afterNodeIndex)
    ) {
      return 'gap' as const;
    }
    if (
      installed &&
      !discardPending &&
      !replaceCheckpoint &&
      (nodeIndex < installed.afterNodeIndex ||
        pushIndex < installed.pushIndex ||
        outcomeIndex < installed.outcomeIndex ||
        admittedThroughPushIndex < installed.admittedThroughPushIndex ||
        pushIndex - installed.pushIndex > nodeIndex - installed.afterNodeIndex)
    ) {
      return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
    }
    const progress: IInstalledNodeView<DELIVERY> = {
      generation,
      sessionId,
      identity: installed?.identity ?? structuredClone(identity),
      nodeId,
      sessionKey,
      afterNodeIndex: nodeIndex,
      pushIndex,
      outcomeIndex,
      admittedThroughPushIndex,
    };
    return progress;
  },
);
