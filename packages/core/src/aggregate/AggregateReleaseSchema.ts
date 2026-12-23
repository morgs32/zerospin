import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from './types.ts';

export class AggregateRelease {}

export const AggregateReleaseSchema = Schema.declare(
  (input: unknown): input is IAnyAggregateRelease =>
    input instanceof AggregateRelease,
);
