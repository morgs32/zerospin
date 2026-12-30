import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const exportedOrganizations = Schema.Array(
  Schema.Struct({ id: Schema.String, admin: Schema.String }),
);
export const organizationExportV1 = makeModel({
  definition: defineModel({ name: 'organizationExport', abbreviation: 'oex' }),
  version: 1,
  attributes: {
    requestedBy: primitives.text(),
    organizations: primitives.json({ schema: exportedOrganizations }),
  },
  indexes: [],
});
