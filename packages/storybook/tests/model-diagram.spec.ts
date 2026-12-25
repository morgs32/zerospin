import { projectModelSpec } from '@zerospin/core/system/project/projectModelSpec';
import * as sdk from '@zerospin/sdk/browser';
import { expect, it } from 'vitest';

import { layoutModelCards, makeModelDiagram } from '../src/makeModelDiagram.js';

const cart = sdk.defineModel({ name: 'cart', abbreviation: 'crt' });
const item = sdk.defineModel({ name: 'item', abbreviation: 'itm' });
const fieldsV2 = { externalId: sdk.modelId({ model: cart }) };
const fieldsV10 = {
  ...fieldsV2,
  cartId: sdk.modelRef({
    model: cart,
    relation: 'cart',
    inverse: 'items',
    nullable: true,
  }),
};
const cartV1 = projectModelSpec(
  sdk.makeModel({ definition: cart, version: 1, attributes: {}, indexes: [] }),
);
const itemV2 = projectModelSpec(
  sdk.makeModel({
    definition: item,
    version: 2,
    attributes: fieldsV2,
    indexes: [],
  }),
);
const itemV10 = projectModelSpec(
  sdk.makeModel({
    definition: item,
    version: 10,
    attributes: fieldsV10,
    indexes: [],
  }),
);
const shop = { cart: { 1: cartV1 }, item: { 2: itemV2, 10: itemV10 } };
const data = { aggregates: { shop }, services: { shop } };
const initial = makeModelDiagram(data, new Map(), () => {});
const defaults = layoutModelCards(initial.owners, new Map()).filter(
  node => node.type === 'model',
);

const aggregate = { source: defaults[1]!.id, target: defaults[0]!.id };
const service = { source: defaults[3]!.id, target: defaults[2]!.id };

it.each([
  { select: [], versions: [10, 10], refs: [aggregate, service] },
  { select: [aggregate], versions: [2, 10], refs: [service] },
  { select: [service], versions: [10, 2], refs: [aggregate] },
  { select: [aggregate, service], versions: [2, 2], refs: [] },
])(
  'connects exactly the owner-local references for Aggregate and Service versions $versions',
  ({ select, versions, refs }) => {
    const selected = new Map(select.map(({ source }) => [source, 2]));
    const { owners, edges } = makeModelDiagram(data, selected, () => {});
    const cards = layoutModelCards(owners, new Map()).filter(
      node => node.type === 'model',
    );
    expect(
      cards.map(({ data }) => [
        data.owner,
        data.model.modelName,
        data.model.version,
      ]),
    ).toEqual([
      ['Aggregate shop', 'cart', 1],
      ['Aggregate shop', 'item', versions[0]],
      ['Service shop', 'cart', 1],
      ['Service shop', 'item', versions[1]],
    ]);
    expect(edges).toMatchObject(
      refs.map(pair => ({
        ...pair,
        sourceHandle: 'cartId',
        targetHandle: 'id',
      })),
    );
    expect(new Set(edges.map(edge => edge.id)).size).toBe(edges.length);
  },
);

const singleServiceCard = {
  aggregates: { shop },
  services: { shop: { item: { 2: itemV2 } } },
};

it('selects the latest available version per owner and keeps the nullable reference distinct from a plain ID', () => {
  const { owners } = makeModelDiagram(singleServiceCard, new Map(), () => {});
  const cards = layoutModelCards(owners, new Map()).filter(
    node => node.type === 'model',
  );
  expect(cards.map(card => card.data.model.version)).toEqual([1, 10, 2]);
  expect(cards[1]!.data.model.propertiesShape).toMatchObject({
    id: { kind: 'id', nullable: false },
    cartId: { kind: 'id', nullable: true },
    externalId: { kind: 'id', nullable: false },
  });
});

it('keeps a single Service card within its owner at the dragged world position', () => {
  const { owners } = makeModelDiagram(singleServiceCard, new Map(), () => {});
  const nodes = layoutModelCards(owners, new Map());
  const card = nodes.find(
    node => node.type === 'model' && node.data.owner === 'Service shop',
  )!;
  const service = nodes.find(node => node.id === card.parentId)!;
  const position = {
    x: service.position.x + card.position.x + 120,
    y: service.position.y + card.position.y + 40,
  };
  expect(service.width).toBeGreaterThan(card.position.x + 120 + card.width!);
  const moved = layoutModelCards(owners, new Map([[card.id, position]]));
  const owner = moved.find(node => node.id === service.id)!;
  const movedCard = moved.find(node => node.id === card.id)!;
  expect({
    x: owner.position.x + movedCard.position.x,
    y: owner.position.y + movedCard.position.y,
  }).toEqual(position);
});
