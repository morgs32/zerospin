import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const NodePushAdmissionSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Admitted'),
    id: makeAbbreviationIdSchema('cmd'),
  }),
  Schema.Struct({ _tag: Schema.Literal('AlreadyAdmitted') }),
]);
export type INodePushAdmission = typeof NodePushAdmissionSchema.Type;
