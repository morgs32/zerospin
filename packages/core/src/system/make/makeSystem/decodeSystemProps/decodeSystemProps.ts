import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateReleaseSchema } from '../../../../aggregate/AggregateReleaseSchema.ts';
import {
  AuthoredNameSchema,
  makeAuthoredNameRegistry,
} from '../../../../declaration/AuthoredNameSchema.ts';
import { VersionSchema } from '../../../../declaration/VersionSchema.ts';
import { ServiceReleaseSchema } from '../../../../service/make/makeService.ts';
import type { ISystem } from '../../../types.ts';
import type { IRetiredRelease } from '../retired.ts';

export const SystemSchema = Schema.Struct({
  name: AuthoredNameSchema,
  aggregates: makeAuthoredNameRegistry(
    Schema.Struct({
      releases: Schema.Record(Schema.String, AggregateReleaseSchema).check(
        Schema.isMinProperties(1),
      ),
      scheduleDispatcher: Schema.optionalKey(VersionSchema),
      retiredReleases: Schema.optionalKey(Schema.Array(VersionSchema)),
    }),
  ),
  services: makeAuthoredNameRegistry(
    Schema.Struct({
      releases: Schema.Record(Schema.String, ServiceReleaseSchema),
      scheduleDispatcher: Schema.optionalKey(VersionSchema),
      retiredReleases: Schema.optionalKey(Schema.Array(VersionSchema)),
    }),
  ),
});

function releaseRegistration<S extends Schema.Top>(release: S) {
  return Schema.Union([
    release,
    Schema.TaggedStruct('RetiredRelease', { release }),
  ]);
}

const SystemPropsSchema = Schema.Struct({
  name: AuthoredNameSchema,
  aggregates: makeAuthoredNameRegistry(
    Schema.Struct({
      releases: Schema.Record(
        Schema.String,
        releaseRegistration(AggregateReleaseSchema),
      ).check(Schema.isMinProperties(1)),
      scheduleDispatcher: Schema.optionalKey(VersionSchema),
    }),
  ),
  services: Schema.optionalKey(
    makeAuthoredNameRegistry(
      Schema.Struct({
        releases: Schema.Record(
          Schema.String,
          releaseRegistration(ServiceReleaseSchema),
        ),
        scheduleDispatcher: Schema.optionalKey(VersionSchema),
      }),
    ),
  ),
});

function normalizeRegistration<RELEASE extends { version: number }>(props: {
  readonly releases: Readonly<
    Record<string, RELEASE | IRetiredRelease<RELEASE>>
  >;
  readonly scheduleDispatcher?: number;
}) {
  const retiredReleases: number[] = [];
  const releases = mapValues(props.releases, entry => {
    if ('_tag' in entry) {
      retiredReleases.push(entry.release.version);
      return entry.release;
    }
    return entry;
  });
  return {
    ...props,
    releases,
    ...(retiredReleases.length > 0 ? { retiredReleases } : {}),
  };
}

export function decodeSystemProps(props: unknown): ISystem {
  const { name, aggregates, services } = Schema.decodeUnknownSync(
    SystemPropsSchema,
    {
      onExcessProperty: 'error',
    },
  )(props);
  return {
    name,
    aggregates: mapValues(aggregates, normalizeRegistration),
    services: mapValues(services ?? {}, normalizeRegistration),
  };
}
