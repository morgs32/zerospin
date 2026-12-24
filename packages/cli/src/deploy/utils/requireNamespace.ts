import { makeZerospinError, type IAnyError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IWorkerVersionBinding } from './readWorkerVersionBindings.js';

export interface INamespace {
  name: string;
  class_name: string;
  script_name?: string;
  namespaceId?: string;
}

export function requireNamespace(
  bindings: readonly IWorkerVersionBinding[],
  expected: INamespace,
  workerName: string,
): Effect.Effect<INamespace & { namespaceId: string }, IAnyError> {
  const binding = bindings.find(binding => binding.name === expected.name);
  if (
    binding?.type !== 'durable_object_namespace' ||
    binding.class_name !== expected.class_name ||
    !binding.namespace_id ||
    (binding.script_name ?? workerName) !== (expected.script_name ?? workerName)
  ) {
    return Effect.fail(
      makeZerospinError({
        code: 'zerospin-agent-worker-namespace-unverified',
        message: `Could not verify the ${expected.name} namespace on Worker ${workerName}.`,
      }),
    );
  }
  if (
    expected.namespaceId !== undefined &&
    binding.namespace_id !== expected.namespaceId
  ) {
    return Effect.fail(
      makeZerospinError({
        code: 'zerospin-agent-worker-namespace-changed',
        message: `Worker ${workerName} would change the ${expected.name} namespace.`,
      }),
    );
  }
  return Effect.succeed({ ...expected, namespaceId: binding.namespace_id });
}
