import * as sdk from '@zerospin/sdk/browser';

export const listItem = sdk.defineModel({
  name: 'listItem',
  abbreviation: 'lit',
});
export const listItemV1 = sdk.makeModel({
  definition: listItem,
  version: 1,
  attributes: { text: sdk.primitives.text() },
  indexes: [],
});
