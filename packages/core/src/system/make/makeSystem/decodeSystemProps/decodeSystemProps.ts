import * as Schema from 'effect/Schema';

import { AggregateAgentReleaseSchema } from '../../../../agent/AggregateAgentReleaseSchema.ts';
import { ServiceAgentReleaseSchema } from '../../../../agent/ServiceAgentReleaseSchema.ts';
import { AggregateReleaseSchema } from '../../../../aggregate/AggregateReleaseSchema.ts';
import {
  AuthoredNameSchema,
  makeAuthoredNameRegistry,
} from '../../../../declaration/AuthoredNameSchema.ts';
import { VersionSchema } from '../../../../declaration/VersionSchema.ts';
import { ServiceReleaseSchema } from '../../../../service/make/makeService.ts';
import type { ISystem } from '../../../types.ts';

export const SystemSchema = Schema.Struct({
  name: AuthoredNameSchema,
  aggregates: makeAuthoredNameRegistry(
    Schema.Struct({
      releases: Schema.Record(Schema.String, AggregateReleaseSchema).check(
        Schema.isMinProperties(1),
      ),
      scheduleDispatchers: Schema.optionalKey(
        Schema.Record(Schema.String, VersionSchema),
      ),
      agents: Schema.optionalKey(
        makeAuthoredNameRegistry(AggregateAgentReleaseSchema),
      ),
    }),
  ),
  services: makeAuthoredNameRegistry(
    Schema.Struct({
      releases: Schema.Record(Schema.String, ServiceReleaseSchema),
      scheduleDispatchers: Schema.optionalKey(
        Schema.Record(Schema.String, VersionSchema),
      ),
      agents: Schema.optionalKey(
        makeAuthoredNameRegistry(ServiceAgentReleaseSchema),
      ),
    }),
  ),
});

const SystemPropsSchema = Schema.Struct({
  ...SystemSchema.fields,
  services: Schema.optionalKey(SystemSchema.fields.services),
});

export function decodeSystemProps(props: unknown): ISystem {
  const { name, aggregates, services } = Schema.decodeUnknownSync(
    SystemPropsSchema,
    {
      onExcessProperty: 'error',
    },
  )(props);
  return { name, aggregates, services: services ?? {} };
}
