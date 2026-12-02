import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateAgentReleaseSchema } from '../../../../agent/AggregateAgentReleaseSchema.ts';
import { ServiceAgentReleaseSchema } from '../../../../agent/ServiceAgentReleaseSchema.ts';
import { AggregateReleaseSchema } from '../../../../aggregate/make/makeAggregateRelease.ts';
import {
  AuthoredNameSchema,
  makeAuthoredNameRegistry,
} from '../../../../declaration/AuthoredNameSchema.ts';
import { VersionSchema } from '../../../../declaration/VersionSchema.ts';
import { ServiceReleaseSchema } from '../../../../service/make/makeServiceRelease.ts';
import type { ISystem } from '../../../types.ts';

const SystemPropsSchema = Schema.Struct({
  name: AuthoredNameSchema,
  aggregateAgents: Schema.optionalKey(
    makeAuthoredNameRegistry(
      makeAuthoredNameRegistry(
        Schema.Struct({
          releases: Schema.Record(Schema.String, AggregateAgentReleaseSchema),
          active: Schema.optionalKey(VersionSchema),
        }),
      ),
    ),
  ),
  serviceAgents: Schema.optionalKey(
    makeAuthoredNameRegistry(
      makeAuthoredNameRegistry(
        Schema.Struct({
          releases: Schema.Record(Schema.String, ServiceAgentReleaseSchema),
          active: Schema.optionalKey(VersionSchema),
        }),
      ),
    ),
  ),
  aggregates: makeAuthoredNameRegistry(
    Schema.Struct({
      releases: Schema.Record(Schema.String, AggregateReleaseSchema),
    }),
  ),
  services: Schema.optionalKey(
    makeAuthoredNameRegistry(
      Schema.Struct({
        releases: Schema.Record(Schema.String, ServiceReleaseSchema),
      }),
    ),
  ),
});

export function decodeSystemProps(props: unknown): ISystem {
  const decodedProps = Schema.decodeUnknownSync(SystemPropsSchema, {
    onExcessProperty: 'error',
  })(props);
  return {
    name: decodedProps.name,
    aggregateAgents: mapValues(decodedProps.aggregateAgents ?? {}, nodes => ({
      ...nodes,
    })),
    serviceAgents: mapValues(decodedProps.serviceAgents ?? {}, nodes => ({
      ...nodes,
    })),
    aggregates: mapValues(decodedProps.aggregates, versions => ({
      ...versions,
      releases: { ...versions.releases },
    })),
    services: mapValues(decodedProps.services ?? {}, versions => ({
      ...versions,
      releases: { ...versions.releases },
    })),
  };
}
