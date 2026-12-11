import { useMemo, useSyncExternalStore } from 'react';

import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type NodeProps,
  type OnNodesChange,
  type XYPosition,
} from '@xyflow/react';

import {
  layoutModelCards,
  makeModelDiagram,
  type IDiagramNode,
  type IModelOwnerNode,
} from './makeModelDiagram.js';
import { ModelCard } from './ModelCard.js';
import type { IModelDiagramData } from './modelData.js';
import { modelStoryLayout } from './modelStoryLayout.js';

function ModelOwner({ data }: NodeProps<IModelOwnerNode>) {
  return (
    <section className="zs-model-owner">
      <h2>{data.label}</h2>
    </section>
  );
}

const nodeTypes = { model: ModelCard, owner: ModelOwner };
const edgeOptions = { markerEnd: { type: MarkerType.ArrowClosed }, zIndex: 1 };
const fitViewOptions = { padding: 0.12, maxZoom: 1 };

export function ModelDiagram({ data }: { data: IModelDiagramData }) {
  const { versions, positions } = useSyncExternalStore(
    modelStoryLayout.subscribe,
    modelStoryLayout.getSnapshot,
  );
  const { owners, edges } = useMemo(
    () => makeModelDiagram(data, versions, modelStoryLayout.selectVersion),
    [data, versions],
  );
  const nodes = useMemo(
    () => layoutModelCards(owners, positions),
    [owners, positions],
  );
  const moveCards: OnNodesChange<IDiagramNode> = changes => {
    const moved = new Map<string, XYPosition>();
    for (const change of changes) {
      if (change.type !== 'position' || !change.position) continue;
      const card = nodes.find(node => node.id === change.id);
      const owner = nodes.find(node => node.id === card?.parentId);
      if (owner) {
        moved.set(change.id, {
          x: owner.position.x + change.position.x,
          y: owner.position.y + change.position.y,
        });
      }
    }
    if (moved.size) modelStoryLayout.moveCards(moved);
  };
  if (!nodes.length) {
    return <p className="zs-model-message">No models declared.</p>;
  }
  return (
    <ReactFlow<IDiagramNode>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      defaultEdgeOptions={edgeOptions}
      onNodesChange={moveCards}
      nodesConnectable={false}
      deleteKeyCode={null}
      fitView
      fitViewOptions={fitViewOptions}
      minZoom={0.05}
      aria-label="Zerospin models"
    >
      <Background gap={22} size={1} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
