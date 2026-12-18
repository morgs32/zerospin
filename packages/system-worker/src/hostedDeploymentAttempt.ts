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
