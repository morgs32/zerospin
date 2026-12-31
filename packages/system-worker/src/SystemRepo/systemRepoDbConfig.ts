import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { OwnerReleaseIdentitySchema } from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { makeTable, primitives, type IAnyTables } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { HostedCatalogCommitSchema } from '../hostedDeploymentAttempt.js';

import { SessionAdmissionSchema } from './sessionWebSocketTickets/SessionAdmissionSchema.js';

export const PENDING_OWNER_INITIALIZATION = 'pending-owner-initialization';

export const OwnerInitializationSchema = Schema.Union([
  Schema.Struct({
    hash: Schema.NonEmptyString,
    localAttemptId: Schema.String.check(Schema.isUUID(4)),
    hosted: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({
    hash: Schema.NonEmptyString,
    localAttemptId: Schema.optionalKey(Schema.Never),
    hosted: Schema.Struct({
      ...HostedCatalogCommitSchema.fields,
      // A pending owner phase includes every registered Aggregate, even with no Services.
      owners: Schema.NullOr(
        Schema.Struct({
          services: Schema.Array(
            Schema.Struct({
              serviceName: Schema.NonEmptyString,
              startupVersions: Schema.Array(VersionSchema),
            }),
          ),
        }),
      ),
    }),
  }),
]);
export type IOwnerInitialization = typeof OwnerInitializationSchema.Type;

export const systemRepoDbConfig = makeDbConfig({
  tables: {
    pendingAggregateAgentRetirements: makeTable({
      name: 'pendingAggregateAgentRetirements',
      shape: {
        aggregateName: primitives.text(),
        aggregateVersion: primitives.integer(),
        aggregateId: primitives.text(),
        agentName: primitives.text(),
        agentVersion: primitives.integer(),
        admissionRetired: primitives.boolean(),
      },
      indexes: [
        {
          name: 'pending_aggregate_agent_retirement_unique',
          columns: [
            'aggregateName',
            'aggregateId',
            'aggregateVersion',
            'agentName',
            'agentVersion',
          ],
          unique: true,
        },
      ],
    }),
    pendingServiceAgentRetirements: makeTable({
      name: 'pendingServiceAgentRetirements',
      shape: {
        serviceName: primitives.text(),
        serviceVersion: primitives.integer(),
        agentName: primitives.text(),
        agentVersion: primitives.integer(),
        admissionRetired: primitives.boolean(),
      },
      indexes: [
        {
          name: 'pending_service_agent_retirement_unique',
          columns: [
            'serviceName',
            'serviceVersion',
            'agentName',
            'agentVersion',
          ],
          unique: true,
        },
      ],
    }),
    currentSystemSpec: makeTable({
      name: 'currentSystemSpec',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        currentSystemSpecHash: primitives.text(),
      },
    }),
    acceptedSystemSpecs: makeTable({
      name: 'acceptedSystemSpecs',
      shape: {
        hash: primitives.text({ unique: true }),
        spec: primitives.json({
          schema: SystemSpecSchema,
        }),
        ownerReleases: primitives.json({
          schema: Schema.Array(OwnerReleaseIdentitySchema),
        }),
      },
    }),
    sessionWebSocketTickets: makeTable({
      name: 'sessionWebSocketTickets',
      shape: {
        ticketHash: primitives.text({ unique: true }),
        sessionFamily: primitives.enum({ values: ['aggregate', 'service'] }),
        admission: primitives.json({ schema: SessionAdmissionSchema }),
        expiresAt: primitives.date(),
      },
    }),
    aggregates: makeTable({
      name: 'aggregates',
      shape: {
        aggregateName: primitives.text(),
        aggregateId: primitives.text(),
      },
      indexes: [
        {
          name: 'aggregates_aggregate_name_aggregate_id_unique',
          columns: ['aggregateName', 'aggregateId'],
          unique: true,
        },
      ],
    }),
    repos: makeTable({
      name: 'repos',
      shape: {
        repoType: primitives.text(),
        repoName: primitives.text(),
        tableNames: primitives.json({
          schema: Schema.Array(Schema.String),
        }),
      },
      indexes: [
        {
          name: 'repos_repo_type_repo_name_unique',
          columns: ['repoType', 'repoName'],
          unique: true,
        },
      ],
    }),
  } satisfies IAnyTables,
});
