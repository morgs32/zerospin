import type { Edge, Node, XYPosition } from '@xyflow/react';
import type { IModelSpec } from '@zerospin/core/models/types';

import type { IModelDiagramData } from './modelData.js';

export type IModelCardNode = Node<
  {
    model: IModelSpec;
    versions: number[];
    owner: string;
    selectVersion: (id: string, version: number) => void;
  },
  'model'
>;

export type IModelOwnerNode = Node<{ label: string }, 'owner'>;
export type IDiagramNode = IModelOwnerNode | IModelCardNode;

const cardWidth = 360;
const gap = 60;
const margin = 28;
const ownerHeader = 60;

function modelReferenceEdges(model: IModelSpec, ownerId: string): Edge[] {
  const source = ownerId + '/' + encodeURIComponent(model.modelName);
  const edges: Edge[] = [];
  for (const fieldName of Object.keys(model.propertiesShape)) {
    const field = model.propertiesShape[fieldName]!;
    if (!('references' in field) || !field.references) continue;
    const { tableName, columnName } = field.references;
    edges.push({
      id: source + '/ref/' + encodeURIComponent(fieldName),
      source,
      sourceHandle: encodeURIComponent(fieldName),
      target: ownerId + '/' + encodeURIComponent(tableName),
      targetHandle: encodeURIComponent(columnName),
      ariaLabel: `${model.modelName}.${fieldName} → ${tableName}.${columnName}`,
    });
  }
  return edges;
}

export function makeModelDiagram(
  data: IModelDiagramData,
  selectedVersions: ReadonlyMap<string, number>,
  positions: ReadonlyMap<string, XYPosition>,
  selectVersion: (id: string, version: number) => void,
) {
  const nodes: IDiagramNode[] = [];
  const edges: Edge[] = [];
  let nextOwnerY = 0;

  function addOwners(label: string, owners: IModelDiagramData['aggregates']) {
    for (const ownerName of Object.keys(owners).sort()) {
      const models = owners[ownerName]!;
      const names = Object.keys(models).sort();
      if (names.length === 0) continue;
      const ownerId = label + '/' + encodeURIComponent(ownerName);
      const modelId = (name: string) =>
        ownerId + '/' + encodeURIComponent(name);
      const cards: IModelCardNode[] = [];
      const columns = Math.min(names.length, 3);
      let rowY = nextOwnerY + ownerHeader;
      let rowHeight = 0;
      let left = 0;
      let top = nextOwnerY;
      let right = Math.max(600, margin + columns * (cardWidth + gap));
      let bottom = nextOwnerY + 320;

      for (const [index, name] of names.entries()) {
        const id = modelId(name);
        const versions = Object.values(models[name]!).sort(
          (a, b) => b.version - a.version,
        );
        const model =
          versions.find(item => item.version === selectedVersions.get(id)) ??
          versions[0];
        if (!model) continue;
        const column = index % columns;
        if (index > 0 && column === 0) {
          rowY += rowHeight + gap;
          rowHeight = 0;
        }
        // Reserve room for every version so switching one card leaves its neighbors in place.
        const height =
          78 +
          32 *
            Math.max(
              ...versions.map(item => Object.keys(item.propertiesShape).length),
            );
        rowHeight = Math.max(rowHeight, height);
        const position = positions.get(id) ?? {
          x: margin + column * (cardWidth + gap),
          y: rowY,
        };
        left = Math.min(left, position.x - margin);
        top = Math.min(top, position.y - ownerHeader);
        right = Math.max(right, position.x + cardWidth + margin);
        bottom = Math.max(bottom, position.y + height + gap);
        cards.push({
          id,
          type: 'model',
          parentId: ownerId,
          position,
          extent: 'parent',
          zIndex: 2,
          width: cardWidth,
          dragHandle: '.zs-model-heading',
          ariaLabel: label + ' ' + ownerName + ', model ' + name,
          data: {
            owner: label + ' ' + ownerName,
            model,
            versions: versions.map(item => item.version),
            selectVersion,
          },
        });

        edges.push(...modelReferenceEdges(model, ownerId));
      }

      nodes.push({
        type: 'owner',
        id: ownerId,
        position: { x: left, y: top },
        width: right - left,
        height: bottom - top,
        data: { label: label + ' ' + ownerName },
        draggable: false,
        selectable: false,
        focusable: false,
      });
      for (const card of cards) {
        nodes.push({
          ...card,
          position: { x: card.position.x - left, y: card.position.y - top },
        });
      }
      nextOwnerY = bottom + gap;
    }
  }
  addOwners('Aggregate', data.aggregates);
  addOwners('Service', data.services);
  return { nodes, edges };
}
