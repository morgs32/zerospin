import type { AdmittedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';

/** Complete admitted occurrence transported with its bound service owner. */
export type IServiceCommandOccurrence =
  typeof AdmittedServiceCommandSchema.Type;
