import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { makeCommandPayloadCodec } from '../contracts/makeCommandPayloadCodec.ts';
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
    throw makeZerospinError('node-command-invalid');
  }
  // Schema.Struct({}) also accepts non-null primitives and undeclared fields.
  const payload =
    Object.keys(contract.payload).length === 0
      ? Schema.fromJsonString(Schema.Record(Schema.String, Schema.Never))
      : makeCommandPayloadCodec(contract.payload);
  Schema.decodeEffect(payload)(command.payload, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'node-command-invalid',
      prefix: 'Invalid Node command payload',
    }),
    Effect.runSync,
  );
}
