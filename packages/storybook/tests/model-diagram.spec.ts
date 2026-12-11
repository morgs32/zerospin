import { projectModelSpec } from '@zerospin/core/system/project/projectModelSpec';
import * as sdk from '@zerospin/sdk/browser';
import { expect, it } from 'vitest';

import { layoutModelCards, makeModelDiagram } from '../src/makeModelDiagram.js';

it('selects each owner-local model version independently and connects exactly its declared reference fields', () => {
  const cart = sdk.defineModel({ name: 'cart', abbreviation: 'crt' });
  const item = sdk.defineModel({ name: 'item', abbreviation: 'itm' });
  const cartV1 = projectModelSpec(
    sdk.makeModelVersion(cart, { version: 1, attributes: {}, indexes: [] }),
  );
  const itemV2 = projectModelSpec(
    sdk.makeModelVersion(item, {
      version: 2,
      attributes: { externalId: sdk.modelId({ model: cart }) },
      indexes: [],
    }),
  );
  const itemV10 = projectModelSpec(
    sdk.makeModelVersion(item, {
      version: 10,
      attributes: {
        cartId: sdk.modelRef({
          model: cart,
          relation: 'cart',
          inverse: 'items',
          nullable: true,
        }),
        externalId: sdk.modelId({ model: cart }),
      },
      indexes: [],
    }),
  );
  const data = {
    aggregates: {
      shop: { cart: { 1: cartV1 }, item: { 2: itemV2, 10: itemV10 } },
    },
    services: { shop: { item: { 2: itemV2 } } },
  };
  const graph = makeModelDiagram(data, new Map(), () => {});
  const nodes = layoutModelCards(graph.owners, new Map());
  const cards = nodes.filter(node => node.type === 'model');
  expect(
    cards.map(node => [
      node.data.owner,
      node.data.model.modelName,
      node.data.model.version,
    ]),
  ).toEqual([
    ['Aggregate shop', 'cart', 1],
    ['Aggregate shop', 'item', 10],
    ['Service shop', 'item', 2],
  ]);
  const aggregateItem = cards[1]!;
  expect(aggregateItem.data.model.propertiesShape).toMatchObject({
    id: { kind: 'id', nullable: false },
    cartId: { kind: 'id', nullable: true },
    externalId: { kind: 'id' },
  });
  expect(graph.edges).toMatchObject([
    {
      source: aggregateItem.id,
      sourceHandle: 'cartId',
      target: cards[0]!.id,
      targetHandle: 'id',
    },
  ]);
  expect(graph.edges).toHaveLength(1);

  // The Service has one model. A drag can move it within its owner and keeps its world position.
  const serviceItem = cards[2]!;
  const service = nodes.find(node => node.id === serviceItem.parentId)!;
  const draggedPosition = {
    x: service.position.x + serviceItem.position.x + 120,
    y: service.position.y + serviceItem.position.y + 40,
  };
  expect(service.width).toBeGreaterThan(
    serviceItem.position.x + 120 + serviceItem.width!,
  );
  const dragged = layoutModelCards(
    graph.owners,
    new Map([[serviceItem.id, draggedPosition]]),
  );
  const movedItem = dragged.find(node => node.id === serviceItem.id)!;
  const movedService = dragged.find(node => node.id === serviceItem.parentId)!;
  expect({
    x: movedItem.position.x + movedService.position.x,
    y: movedItem.position.y + movedService.position.y,
  }).toEqual(draggedPosition);

  const switched = makeModelDiagram(
    data,
    new Map([[aggregateItem.id, 2]]),
    () => {},
  );
  expect(
    layoutModelCards(switched.owners, new Map())
      .filter(node => node.type === 'model')
      .map(node => node.data.model.version),
  ).toEqual([1, 2, 2]);
  expect(switched.edges).toEqual([]);
});
