import * as Exit from 'effect/Exit';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';

import { SystemSchema } from './make/makeSystem/decodeSystemProps/decodeSystemProps.ts';
import { TelemetryConfigSchema } from './TelemetryConfigSchema.ts';
import type { ISystemConfig } from './types.ts';

const decodeConfig = Schema.decodeUnknownExit(
  Schema.Struct({
    managedRuntime: Schema.declare(ManagedRuntime.isManagedRuntime),
    telemetry: Schema.optional(TelemetryConfigSchema),
    wrangler: Schema.optional(Schema.JsonObject),
    system: SystemSchema,
  }),
  { onExcessProperty: 'error' },
);

/** Validate live configuration capabilities without copying or executing them. */
export const ZerospinConfigSchema = Schema.declare<ISystemConfig>(
  (input): input is ISystemConfig => Exit.isSuccess(decodeConfig(input)),
);
