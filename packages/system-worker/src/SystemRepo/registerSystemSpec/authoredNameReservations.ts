import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

/** These keys belong to the System instance for its lifetime, independently of retained snapshots. */
const aggregateNameKey = (name: string) => 'authoredName/aggregate/' + name;
const serviceNameKey = (name: string) => 'authoredName/service/' + name;

export function findAuthoredNameConflict(kv: SyncKvStorage, spec: ISystemSpec) {
  const aggregateName = Object.keys(spec.aggregates).find(
    name => kv.get(serviceNameKey(name)) === true,
  );
  if (aggregateName !== undefined) {
    return makeZerospinError({
      code: 'system-spec-version-mismatch',
      message: `Cannot register Aggregate ${aggregateName}. This System instance reserved that name for a Service.`,
    });
  }
  const serviceName = Object.keys(spec.services).find(
    name => kv.get(aggregateNameKey(name)) === true,
  );
  if (serviceName !== undefined) {
    return makeZerospinError({
      code: 'system-spec-version-mismatch',
      message: `Cannot register Service ${serviceName}. This System instance reserved that name for an Aggregate.`,
    });
  }
  return undefined;
}

export function reserveAuthoredNames(kv: SyncKvStorage, spec: ISystemSpec) {
  for (const name of Object.keys(spec.aggregates)) {
    const key = aggregateNameKey(name);
    if (kv.get(key) !== true) kv.put(key, true);
  }
  for (const name of Object.keys(spec.services)) {
    const key = serviceNameKey(name);
    if (kv.get(key) !== true) kv.put(key, true);
  }
}
