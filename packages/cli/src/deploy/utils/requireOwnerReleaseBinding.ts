import {
  getOwnerReleaseBindingName,
  getOwnerReleaseWorkerName,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IWorkerVersionBinding } from './readWorkerVersionBindings.js';

export function requireOwnerReleaseBinding(props: {
  bindings: readonly IWorkerVersionBinding[];
  systemWorkerName: string;
  release: IOwnerRelease;
}) {
  const { bindings, systemWorkerName, release } = props;
  const name = getOwnerReleaseBindingName(release);
  const service = getOwnerReleaseWorkerName(systemWorkerName, release);
  const binding = bindings.find(entry => entry.name === name);
  if (
    binding?.type !== 'service' ||
    binding.service !== service ||
    (binding.environment ?? 'production') !== 'production' ||
    (binding.entrypoint ?? 'default') !== 'default'
  ) {
    return Effect.fail(
      makeZerospinError({
        code: 'zerospin-owner-release-binding-changed',
        message: `Expected owner Worker ${service} on binding ${name}.`,
      }),
    );
  }
  return Effect.void;
}
