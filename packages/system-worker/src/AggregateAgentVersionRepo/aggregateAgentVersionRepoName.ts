import { RoutePattern } from '@remix-run/route-pattern';
import {
  VersionFromStringSchema,
  VersionSchema,
} from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const AggregateAgentProjectionKeySchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
});

/** Physical AggregateAgentVersionRepo identity shared by lookup and inspection. */
export const aggregateAgentVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.aggregateAgentVersionRepo,
  keyCodec: Schema.Struct({
    ...AggregateAgentProjectionKeySchema.fields,
    aggregateVersion: VersionFromStringSchema,
    agentVersion: VersionFromStringSchema,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:aggregateVersion/:agentName/:agentVersion',
  ),
};

export const aggregateAgentVersionRepoNameUtils = makeRepoNameUtils(
  aggregateAgentVersionRepoName,
);
