import type { IHarnessOwner } from './executionTypes.ts';

/** A Chain is shared across releases of the same Service or Aggregate instance. */
export function harnessAddress(owner: IHarnessOwner) {
  return owner.kind === 'aggregate'
    ? { aggregateName: owner.release.name, aggregateId: owner.aggregateId }
    : { serviceName: owner.release.name };
}
