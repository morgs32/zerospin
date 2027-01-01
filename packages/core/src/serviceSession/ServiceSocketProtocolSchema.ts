import { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { ServiceNodePushSchema } from '../contracts/CommandSchema.ts';
import { ActorSocketReadinessSchema } from '../Node/ActorSocketReadinessSchema.ts';
import { NodePushAdmissionSchema } from '../Node/NodePushAdmissionSchema.ts';

import { ServicePushResolutionPageSchema } from './ServicePushResolutionSchema.ts';
import {
  ServiceCheckpointSchema,
  ServiceResourcePageSchema,
  ServiceResourceRequestSchema,
} from './ServiceResourceChangesSchema.ts';

const ServiceNonNegativeIndexSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
export const ServicePositiveIndexSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
/** Protocol codecs describe transport; canonical service admission owns domain validation. */
export const ServiceSocketClientMessageSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('resume'),
    nodeId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal('readResourceChanges'),
    request: ServiceResourceRequestSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('readPushResolutions'),
    afterPushIndex: ServiceNonNegativeIndexSchema,
    through: ServiceNonNegativeIndexSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('pushServiceCommand'),
    command: ServiceNodePushSchema,
  }),
]);
export const ServiceSocketServerMessageSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('recovery-required'),
    ...ServiceCheckpointSchema.fields,
  }),
  Schema.Struct({
    type: Schema.Literal('resourcePage'),
    page: ServiceResourcePageSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('pushResolutions'),
    page: ServicePushResolutionPageSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('recovery-failed'),
    failure: PublicFailureSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('serviceCommandAdmission'),
    admission: NodePushAdmissionSchema,
    pushIndex: ServicePositiveIndexSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('serviceCommandAdmissionFailed'),
    pushIndex: ServicePositiveIndexSchema,
    failure: PublicFailureSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('state-required'),
    reason: Schema.Literals([
      'node-identity-mismatch',
      'node-producer-not-registered',
      'connection-state-invalid',
      'server-failure',
    ]),
  }),
  ...ActorSocketReadinessSchema.members,
]);
export type IServiceSocketClientMessage =
  typeof ServiceSocketClientMessageSchema.Type;
export type IServiceSocketServerMessage =
  typeof ServiceSocketServerMessageSchema.Type;
