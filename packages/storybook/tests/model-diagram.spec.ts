import { projectModelSpec } from '@zerospin/core/system/project/projectModelSpec';
import * as sdk from '@zerospin/sdk/browser';
import { expect, it } from 'vitest';

import { makeModelDiagram } from '../src/makeModelDiagram.js';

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
  const graph = makeModelDiagram(data, new Map(), new Map(), () => {});
  const cards = graph.nodes.filter(node => node.type === 'model');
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

  const switched = makeModelDiagram(
    data,
    new Map([[aggregateItem.id, 2]]),
    new Map(),
    () => {},
  );
  expect(
    switched.nodes
      .filter(node => node.type === 'model')
      .map(node => node.data.model.version),
  ).toEqual([1, 2, 2]);
  expect(switched.edges).toEqual([]);
});
