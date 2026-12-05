import { ExternalOutcomeSchema } from '@zerospin/core/contracts/ExternalOutcomeSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { PublicFailureSchema } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import {
  AggregateExternalContinuationSchema,
  AggregateInvocation,
  ServiceExternalContinuationSchema,
  ServiceInvocation,
} from './invocationStorage.js';

export const invocationDbConfig = makeDbConfig({
  tables: {
    externalInvocationProgress: makeTable({
      name: 'externalInvocationProgress',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        acknowledgedEnqueueIndex: primitives.integer(),
      },
    }),
    externalInvocations: makeTable({
      name: 'externalInvocations',
      shape: {
        parentCommandId: primitives.id({ abbreviation: 'cmd' }),
        operationIndex: primitives.integer(),
        enqueueIndex: primitives.integer({ unique: true }),
        assignment: primitives.json({
          schema: Schema.Union([ServiceInvocation, AggregateInvocation]),
        }),
        status: primitives.text(),
        externalOutcome: primitives.json({
          schema: ExternalOutcomeSchema,
          nullable: true,
        }),
        submission: primitives.json({
          schema: Schema.Union([
            ServiceExternalContinuationSchema,
            AggregateExternalContinuationSchema,
          ]),
          nullable: true,
        }),
        conflict: primitives.json({
          schema: PublicFailureSchema,
          nullable: true,
        }),
      },
      indexes: [
        {
          name: 'external_invocation_position',
          columns: ['parentCommandId', 'operationIndex'],
          unique: true,
        },
      ],
    }),
  },
});
