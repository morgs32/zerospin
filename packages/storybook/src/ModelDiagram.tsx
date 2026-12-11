import { useCallback, useMemo, useState } from 'react';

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
  const [versions, setVersions] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [positions, setPositions] = useState<ReadonlyMap<string, XYPosition>>(
    () => new Map(),
  );
  const selectVersion = useCallback((id: string, version: number) => {
    setVersions(current => new Map(current).set(id, version));
  }, []);
  const { owners, edges } = useMemo(
    () => makeModelDiagram(data, versions, selectVersion),
    [data, versions, selectVersion],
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
    if (moved.size) setPositions(current => new Map([...current, ...moved]));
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
