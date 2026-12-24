/** A model conflict refuses an evaluation or prediction. Restoration still requires an exact match. */
export const modelOperationConflictCodes: readonly string[] = [
  'operation-row-not-found',
  'operation-referential-integrity-failed',
  'operation-unique-conflict',
  'operation-move-precondition-failed',
];
