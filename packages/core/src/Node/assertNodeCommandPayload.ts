import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { makeCommandPayloadCodec } from '../contracts/makeCommandPayloadCodec.ts';
import type { IContractRelease } from '../contracts/types.ts';
import type { IIdentityBindings } from '../identity/IdentityBindingsSchema.ts';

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

// Both fresh INSERT ... RETURNING and retained rows pass here before the Node
// can commit an allocation, replay a prediction, disclose evidence or push.
export function assertNodePayloadBinding(
  row: { commandName: string; payload: string | null },
  claims: Readonly<Record<string, unknown>>,
  bindings: IIdentityBindings,
) {
  const grant = bindings[row.commandName];
  if (!grant || !Object.hasOwn(bindings, row.commandName)) return;
  const identity = claims.identity;
  const payload = Schema.decodeUnknownOption(EncodedFields)(row.payload);
  if (
    !Schema.is(Fields)(identity) ||
    payload._tag === 'None' ||
    Object.keys(grant.identityBindings).some(field => {
      const source = grant.identityBindings[field];
      return (
        !source ||
        !Object.hasOwn(identity, source) ||
        !Object.hasOwn(payload.value, field) ||
        !isEqual(payload.value[field], identity[source])
      );
    })
  ) {
    throw makeZerospinError('node-command-identity-mismatch');
  }
}

const Fields = Schema.Record(Schema.String, Schema.Unknown);
const EncodedFields = Schema.fromJsonString(Fields);
