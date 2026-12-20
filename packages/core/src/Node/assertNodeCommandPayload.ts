import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeEffectSchema } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IContractRelease } from '../contracts/types.ts';

import type { INodeStream } from './types.ts';

/** Check the exact release used by replay before allocating positions. */
export function assertNodeCommandPayload(
  contract: IContractRelease | undefined,
  command: INodeStream['command'],
) {
  if (
    contract === undefined ||
    contract.commandName !== command.commandName ||
    contract.version !== command.contractVersion
  ) {
    throw makeZerospinError('node-command-contract-mismatch');
  }
  if (!Number.isFinite(Date.parse(command.stagingOutcome.completedAt))) {
    throw makeZerospinError('node-command-input-missing');
  }
  // Schema.Struct({}) also accepts non-null primitives and undeclared fields.
  const payload =
    Object.keys(contract.payload).length === 0
      ? Schema.Record(Schema.String, Schema.Never)
      : makeEffectSchema(contract.payload);
  Schema.decodeEffect(Schema.fromJsonString(payload))(command.payload, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'decode-command-payload-failed',
      prefix: 'Invalid Node command payload',
    }),
    Effect.runSync,
  );
}
