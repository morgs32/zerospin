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
    checkpoint: number;
    minimumInstalls?(advance: number): number;
    before:
      | {
          afterNodeIndex: number;
          position: number;
          dispositionChainHash: string;
        }
      | undefined;
    discardPending: boolean;
    replaceCheckpoint: boolean;
  }) {
    const {
      delivery,
      installed,
      sessionId,
      checkpoint,
      minimumInstalls,
      before,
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
          delivery.afterNodeIndex > nodeIndex))
    ) {
      return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
    }
    if (
      delivery._tag === 'Delta' &&
      (!installed ||
        installed.afterNodeIndex !== delivery.afterNodeIndex ||
        before?.afterNodeIndex !== delivery.afterNodeIndex)
    ) {
      return 'gap' as const;
    }
    if (
      !Number.isSafeInteger(checkpoint) ||
      checkpoint < 0 ||
      metadata.dispositionChainHash === null ||
      !/^[a-f0-9]{64}$/u.test(metadata.dispositionChainHash) ||
      (!discardPending &&
        !replaceCheckpoint &&
        before !== undefined &&
        (nodeIndex < before.afterNodeIndex ||
          checkpoint < before.position ||
          (checkpoint === before.position &&
            metadata.dispositionChainHash !== before.dispositionChainHash)))
    ) {
      return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
    }
    if (installed && !discardPending && !replaceCheckpoint) {
      // A single Aggregate install may cover many positions. Service selected
      // delivery still appends one final per position. Both need a local append.
      const originalCount = pushIndex - installed.pushIndex;
      const installations =
        nodeIndex - installed.afterNodeIndex - originalCount;
      const advance = before ? checkpoint - before.position : 0;
      const required = minimumInstalls?.(advance) ?? advance;
      if (
        originalCount < 0 ||
        installations < 0 ||
        outcomeIndex < installed.outcomeIndex ||
        admittedThroughPushIndex < installed.admittedThroughPushIndex ||
        (before !== undefined &&
          generation === installed.generation &&
          required > installations)
      ) {
        return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
      }
    }
    if (delivery._tag === 'Delta' && installed) {
      // A late ID can retire a prediction without an append. Even a bystander
      // with no private evidence can check that a final and a push could match.
      if (
        nodeIndex === delivery.afterNodeIndex &&
        (delivery.delta.upserted.length > 0 ||
          delivery.delta.deleted.length > 0)
      ) {
        // If outcomeIndex stayed put, the next push remains unresolved. Only
        // a later admitted push can have matched an additional retained final.
        const earlierGap = outcomeIndex === installed.outcomeIndex;
        const minimumFinals = earlierGap ? outcomeIndex + 1 : outcomeIndex;
        const minimumAdmissions = earlierGap ? outcomeIndex + 2 : outcomeIndex;
        if (
          nodeIndex - pushIndex < minimumFinals ||
          checkpoint < minimumFinals ||
          admittedThroughPushIndex < minimumAdmissions
        ) {
          return yield* makeZerospinError(
            'session-snapshot-checkpoint-conflict',
          );
        }
      }
      // A retry can repeat an earlier allocation. A new append must advance both positions.
      for (const entry of delivery.commandCoverage) {
        if (entry.nodeId === null) continue;
        const nodeAdvance = entry.nodeIndex - installed.afterNodeIndex;
        const pushAdvance = entry.pushIndex - installed.pushIndex;
        if (
          (nodeAdvance > 0 &&
            (pushAdvance <= 0 || pushAdvance > nodeAdvance)) ||
          (nodeAdvance <= 0 && (pushAdvance > 0 || pushAdvance < nodeAdvance))
        ) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
      }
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
