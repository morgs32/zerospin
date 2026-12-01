import * as Schema from 'effect/Schema';

import type { ISystemApiRouter } from './types.ts';

export const SystemApiRouterSchema = Schema.declare<ISystemApiRouter>(
  (value): value is ISystemApiRouter =>
    typeof value === 'object' &&
    value !== null &&
    'fetch' in value &&
    typeof value.fetch === 'function',
);
