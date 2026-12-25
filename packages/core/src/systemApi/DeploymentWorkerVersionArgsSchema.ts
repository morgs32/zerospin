import * as Schema from 'effect/Schema';

import { ReviewedCatalogSchema } from '../system/ownerReleaseDeployment.ts';

export const AcceptSystemSpecArgsSchema = Schema.mutable(
  Schema.Tuple([
    Schema.optionalKey(
      Schema.Struct({
        expectedVersionId: Schema.NonEmptyString,
        reviewed: Schema.optionalKey(ReviewedCatalogSchema),
      }),
    ),
  ]),
);

export const DeploymentWorkerVersionArgsSchema = Schema.mutable(
  Schema.Tuple([
    Schema.optionalKey(
      Schema.Struct({ expectedVersionId: Schema.NonEmptyString }),
    ),
  ]),
);

export type IDeploymentWorkerVersionArgs =
  typeof DeploymentWorkerVersionArgsSchema.Encoded;
