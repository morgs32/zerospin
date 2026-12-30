/** Guard, program and extension failures are local to one command evaluation. */
export const commandCallbackFailureCodes: readonly string[] = [
  'aggregate-guard-failed',
  'actor-guard-failed',
  'contract-guard-failed',
  'contract-program-failed',
];

/** An ordinary evaluation can refuse these writes. Restoration must still apply them. */
export const commandRefusalCodes: readonly string[] = [
  ...commandCallbackFailureCodes,
  'operation-json-codec-invalid',
  'operation-row-not-found',
  'operation-referential-integrity-failed',
  'operation-unique-conflict',
  'operation-move-precondition-failed',
];
