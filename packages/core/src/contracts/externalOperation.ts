import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

import { ContinuationReferenceSchema } from './ContractOperationsSchema.ts';

/** The evaluated parent supplies command identity and the emitting release. */
export const PreparedExternalOperationSchema = Schema.Struct({
  operationIndex: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  externalContractName: Schema.String,
  externalContractVersion: VersionSchema,
  payload: Schema.Json,
  continuation: Schema.optionalKey(ContinuationReferenceSchema),
});
export type IPreparedExternalOperation =
  typeof PreparedExternalOperationSchema.Type;
