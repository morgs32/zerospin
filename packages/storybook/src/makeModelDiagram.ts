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

type IProjectedModel = {
  node: Omit<IModelCardNode, 'position'>;
  height: number;
};

type IProjectedOwner = {
  id: string;
  label: string;
  models: IProjectedModel[];
};

export function makeModelDiagram(
  data: IModelDiagramData,
  selectedVersions: ReadonlyMap<string, number>,
  selectVersion: (id: string, version: number) => void,
) {
  const owners: IProjectedOwner[] = [];
  const edges: Edge[] = [];
  function addOwners(label: string, registry: IModelDiagramData['aggregates']) {
    for (const ownerName of Object.keys(registry).sort()) {
      const ownerId = label + '/' + encodeURIComponent(ownerName);
      const ownerLabel = label + ' ' + ownerName;
      const models: IProjectedModel[] = [];
      const declarations = registry[ownerName]!;
      for (const name of Object.keys(declarations).sort()) {
        const id = ownerId + '/' + encodeURIComponent(name);
        const versions = Object.values(declarations[name]!).sort(
          (a, b) => b.version - a.version,
        );
        const model =
          versions.find(item => item.version === selectedVersions.get(id)) ??
          versions[0];
        if (!model) continue;
        // Reserve room for every version so switching one card leaves its neighbors in place.
        const height =
          78 +
          32 *
            Math.max(
              ...versions.map(item => Object.keys(item.propertiesShape).length),
            );
        models.push({
          height,
          node: {
            id,
            type: 'model',
            parentId: ownerId,
            extent: 'parent',
            width: cardWidth,
            zIndex: 2,
            dragHandle: '.zs-model-heading',
            ariaLabel: ownerLabel + ', model ' + name,
            data: {
              owner: ownerLabel,
              model,
              versions: versions.map(item => item.version),
              selectVersion,
            },
          },
        });
        edges.push(...modelReferenceEdges(model, ownerId));
      }
      if (models.length) {
        owners.push({ id: ownerId, label: ownerLabel, models });
      }
    }
  }
  addOwners('Aggregate', data.aggregates);
  addOwners('Service', data.services);
  return { owners, edges };
}

/** Reposition cards and their group bounds without walking declarations on drag. */
export function layoutModelCards(
  owners: readonly IProjectedOwner[],
  positions: ReadonlyMap<string, XYPosition>,
) {
  const nodes: IDiagramNode[] = [];
  let nextOwnerY = 0;
  for (const owner of owners) {
    const columns = Math.min(owner.models.length, 3);
    let rowY = nextOwnerY + ownerHeader;
    let rowHeight = 0;
    let left = 0;
    let top = nextOwnerY;
    let right = Math.max(600, margin + columns * (cardWidth + gap));
    let bottom = nextOwnerY + 320;
    const cards = owner.models.map(({ node, height }, index) => {
      const column = index % columns;
      if (index > 0 && column === 0) {
        rowY += rowHeight + gap;
        rowHeight = 0;
      }
      rowHeight = Math.max(rowHeight, height);
      const position = positions.get(node.id) ?? {
        x: margin + column * (cardWidth + gap),
        y: rowY,
      };
      left = Math.min(left, position.x - margin);
      top = Math.min(top, position.y - ownerHeader);
      right = Math.max(right, position.x + cardWidth + margin);
      bottom = Math.max(bottom, position.y + height + gap);
      return { node, position };
    });
    nodes.push({
      id: owner.id,
      type: 'owner',
      position: { x: left, y: top },
      width: right - left,
      height: bottom - top,
      data: { label: owner.label },
      draggable: false,
      selectable: false,
      focusable: false,
    });
    for (const { node, position } of cards) {
      nodes.push({
        ...node,
        position: { x: position.x - left, y: position.y - top },
      });
    }
    nextOwnerY = bottom + gap;
  }
  return nodes;
}
