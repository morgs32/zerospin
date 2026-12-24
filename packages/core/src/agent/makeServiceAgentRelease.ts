import * as Schema from 'effect/Schema';

import { isServiceContract } from '../contracts/make/constructContractRelease.ts';
import type { IServiceContractRelease } from '../contracts/types.ts';
import { AuthoredNameSchema } from '../declaration/AuthoredNameSchema.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

import {
  commandSchedulesSchema,
  compileCommandSchedules,
} from './compileCommandSchedules.ts';
import type {
  IAuthoredCommandSchedules,
  IScheduleBindings,
  IServiceAgentRelease,
} from './types.ts';

const declarations = new WeakSet<object>();
export function isServiceAgentRelease(
  value: unknown,
): value is IServiceAgentRelease {
  return typeof value === 'object' && value !== null && declarations.has(value);
}

const Identity = Schema.Struct({
  serviceName: AuthoredNameSchema,
  serviceVersion: VersionSchema,
  agentName: AuthoredNameSchema,
  agentVersion: VersionSchema,
});
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    ...Identity.fields,
    commandSchedules: commandSchedulesSchema(isServiceContract),
  }),
  { onExcessProperty: 'error' },
);

export function makeServiceAgentRelease<
  const NAME extends string,
  const VERSION extends number,
  const AGENT extends string,
  const REVISION extends number,
  const BINDINGS extends IScheduleBindings<IServiceContractRelease>,
>(props: {
  serviceName: NAME;
  serviceVersion: VERSION;
  agentName: AGENT;
  agentVersion: REVISION;
  commandSchedules: IAuthoredCommandSchedules<BINDINGS>;
}): IServiceAgentRelease<BINDINGS> & {
  readonly serviceName: NAME;
  readonly serviceVersion: VERSION;
  readonly agentName: AGENT;
  readonly agentVersion: REVISION;
};
export function makeServiceAgentRelease(props: unknown): IServiceAgentRelease {
  const { commandSchedules, ...identity } = decode(props);
  const release = Object.freeze({
    ...identity,
    ...compileCommandSchedules(commandSchedules),
  });
  declarations.add(release);
  return release;
}
