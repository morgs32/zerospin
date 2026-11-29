import { RoutePattern } from '@remix-run/route-pattern';
import {
  VersionFromStringSchema,
  VersionSchema,
} from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const ServiceAgentProjectionKeySchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
});

/** Physical identity of one Agent's selected view at an exact Service release. */
export const serviceAgentVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.serviceAgentVersionRepo,
  keyCodec: Schema.Struct({
    ...ServiceAgentProjectionKeySchema.fields,
    serviceVersion: VersionFromStringSchema,
    agentVersion: VersionFromStringSchema,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:serviceName/:serviceVersion/:agentName/:agentVersion',
  ),
};

export const serviceAgentVersionRepoNameUtils = makeRepoNameUtils(
  serviceAgentVersionRepoName,
);
