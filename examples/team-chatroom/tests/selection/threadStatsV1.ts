import * as sdk from '@zerospin/sdk';

export const threadStatsV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'threadStats', abbreviation: 'ths' }),
  version: 1,
  attributes: { attachmentCount: sdk.primitives.integer() },
  indexes: [],
});
