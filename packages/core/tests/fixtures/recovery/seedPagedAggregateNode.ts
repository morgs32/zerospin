import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateAttachment } from '@zerospin/core/AggregateNode/stageConfirmedChanges';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';

export const fixtureView = 'a'.repeat(64);

export async function seedPagedAggregateNode(
  node: AggregateNode,
  resources: readonly IEncodedResourceShape[],
): Promise<IAggregateAttachment> {
  const { nodeId } = await node.initializePagedStorage();
  const checkpoint = {
    aggregateIndex: 0,
    dispositionChainHash: '0'.repeat(64),
  };
  const ordered = resources.toSorted((left, right) => {
    if (left.modelName !== right.modelName) {
      return left.modelName < right.modelName ? -1 : 1;
    }
    return left.id === right.id ? 0 : left.id < right.id ? -1 : 1;
  });
  const attachment: IAggregateAttachment = {
    ...node.definition,
    nodeId,
    assertCurrent() {
      // The test exclusively owns its Node.
    },
    async readResourceChanges(request) {
      let offset = 0;
      if ('cursor' in request) {
        const previous = ordered.findIndex(
          row =>
            row.modelName === request.cursor.modelName &&
            row.id === request.cursor.resourceId,
        );
        if (previous < 0) throw new Error('Unexpected fixture cursor');
        offset = previous + 1;
      } else if (request.afterIndex !== null) {
        throw new Error('Unexpected incremental recovery in the fixture');
      }
      const rows = ordered.slice(offset, offset + 64).map(resource => ({
        modelName: resource.modelName,
        resourceId: resource.id,
        deleted: false as const,
        lastIndex: 0,
        resource: JSON.stringify(resource),
      }));
      const last = rows.at(-1);
      if (last && offset + rows.length < ordered.length) {
        return {
          checkpoint: null,
          view: null,
          cursor: {
            modelName: last.modelName,
            resourceId: last.resourceId,
            lastIndex: last.lastIndex,
            startedAtIndex: 0,
            binding: fixtureView,
          },
          rows,
        };
      }
      return {
        checkpoint,
        view: aggregateCheckpointView(fixtureView, checkpoint),
        cursor: null,
        rows,
      };
    },
    async readPushResolutions({ through }) {
      if (through !== 0) throw new Error('Unexpected private recovery');
      return { resolutions: [], hasMore: false, through };
    },
  };
  await node.authenticated(node.definition.identity);
  await node.reconcile(attachment);
  return attachment;
}
