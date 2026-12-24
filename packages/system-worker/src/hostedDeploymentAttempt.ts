import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

export const HostedDeploymentAttemptSchema = Schema.Struct({
  attemptId: Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu),
  ),
  acceptanceOrder: VersionSchema,
});
export type IHostedDeploymentAttempt =
  typeof HostedDeploymentAttemptSchema.Type;

/** Service membership follows catalog commits, even if a newer attempt failed readiness. */
export const HostedCatalogCommitSchema = Schema.Struct({
  ...HostedDeploymentAttemptSchema.fields,
  catalogOrder: VersionSchema,
});
export type IHostedCatalogCommit = typeof HostedCatalogCommitSchema.Type;
