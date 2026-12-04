import { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import * as Schema from 'effect/Schema';

import { executeSystemAggregateCommand as executeCommand } from '../../executeSystemAggregateCommand/executeSystemAggregateCommand.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { Initialized } from '../Initialized.js';

/** Schema-backed SystemApi.executeSystemAggregateCommand boundary; domain work starts after decoding. */
export const executeSystemAggregateCommand = rpcMethod({
  name: 'SystemApi.executeSystemAggregateCommand',
  schema: rpcRequestSchema(
    Schema.mutable(
      Schema.Tuple([
        Schema.Struct({
          command: DirectSystemAggregateCommandSchema,
        }),
      ]),
    ),
  ),
  parseError: {
    code: 'system-api-arguments-invalid',
    prefix:
      'SystemApi.executeSystemAggregateCommand received invalid arguments',
  },
  linked: true,
})(
  function* (args) {
    const [{ command }] = args;
    const authResults = yield* Initialized;
    // Admit the original administrative command and recover its canonical result.
    return yield* executeCommand({
      systemId: authResults.systemId,
      callerSignal: authResults.callerSignal,
      command,
    });
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
