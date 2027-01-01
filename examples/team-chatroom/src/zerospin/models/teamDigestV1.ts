import * as sdk from '@zerospin/sdk';

export const teamDigestV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'teamDigest', abbreviation: 'tdig' }),
  version: 1,
  attributes: {
    recipientId: sdk.primitives.text({ nullable: true }),
    throughIndex: sdk.primitives.integer(),
    messageCount: sdk.primitives.integer(),
  },
  indexes: [],
});
