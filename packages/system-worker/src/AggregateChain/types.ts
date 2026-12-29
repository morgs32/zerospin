import type { AdmittedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';

/** Complete admitted command transported with its bound aggregate owner. */
export type IAdmittedAggregateCommand =
  typeof AdmittedAggregateCommandSchema.Type;
