import * as Schema from 'effect/Schema';

import { isAggregateContract } from '../contracts/make/constructContractRelease.ts';
import type { IAggregateContractRelease } from '../contracts/types.ts';
import { AuthoredNameSchema } from '../declaration/AuthoredNameSchema.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

import {
  commandSchedulesSchema,
  compileCommandSchedules,
} from './compileCommandSchedules.ts';
import type {
  IAggregateAgentRelease,
  IAuthoredCommandSchedules,
  IScheduleBindings,
} from './types.ts';

const declarations = new WeakSet<object>();
export function isAggregateAgentRelease(
  value: unknown,
): value is IAggregateAgentRelease {
  return typeof value === 'object' && value !== null && declarations.has(value);
}

const Identity = Schema.Struct({
  aggregateName: AuthoredNameSchema,
  aggregateVersion: VersionSchema,
  agentName: AuthoredNameSchema,
  agentVersion: VersionSchema,
});
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    ...Identity.fields,
    commandSchedules: commandSchedulesSchema(isAggregateContract),
  }),
  { onExcessProperty: 'error' },
);

export function makeAggregateAgentRelease<
  const NAME extends string,
  const VERSION extends number,
  const AGENT extends string,
  const REVISION extends number,
  const BINDINGS extends IScheduleBindings<IAggregateContractRelease>,
>(props: {
  aggregateName: NAME;
  aggregateVersion: VERSION;
  agentName: AGENT;
  agentVersion: REVISION;
  commandSchedules: IAuthoredCommandSchedules<BINDINGS>;
}): IAggregateAgentRelease<BINDINGS> & {
  readonly aggregateName: NAME;
  readonly aggregateVersion: VERSION;
  readonly agentName: AGENT;
  readonly agentVersion: REVISION;
};
export function makeAggregateAgentRelease(
  props: unknown,
): IAggregateAgentRelease {
  const { commandSchedules, ...identity } = decode(props);
  const release = Object.freeze({
    ...identity,
    ...compileCommandSchedules(commandSchedules),
  });
  declarations.add(release);
  return release;
}
