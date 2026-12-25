import type {
  DirectAggregateCommandSchema,
  DirectServiceCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { resolveAdmissionGrant } from './admissionGrant.js';
import { getEmittingSystemSpec } from './getEmittingSystemSpec.js';

const DirectInput = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json),
);

/** The caller supplies only writable fields. The Chain independently verifies the completed payload and facts. */
export const bindDirectPayload = Effect.fn('bindDirectPayload')(function* (
  command:
    | typeof DirectAggregateCommandSchema.Type
    | typeof DirectServiceCommandSchema.Type,
) {
  if (command.origin === 'system') return command.payload;
  const release =
    'aggregateName' in command
      ? {
          aggregateName: command.aggregateName,
          aggregateVersion: command.aggregateVersion,
        }
      : {
          serviceName: command.serviceName,
          serviceVersion: command.serviceVersion,
        };
  const systemSpec = yield* getEmittingSystemSpec(release);
  const { contract, identityBindings } = yield* resolveAdmissionGrant({
    command,
    systemSpec,
  });
  if (!contract.protectedKeys) return command.payload;
  const input = yield* Schema.decodeUnknownEffect(DirectInput)(
    command.payload,
  ).pipe(
    mapParseError({
      code: 'validate-command-payload-failed',
      prefix: 'Invalid direct input',
    }),
  );
  if (contract.protectedKeys.some(key => Object.hasOwn(input, key))) {
    return yield* makeZerospinError('actor-protected-payload-field');
  }
  const { identity } = command.claims;
  if (
    !identityBindings ||
    contract.protectedKeys.some(key => {
      const source = identityBindings[key];
      return !source || !Object.hasOwn(identity, source);
    })
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  // Encoded identity values use the same portable codecs as the corresponding command fields.
  return JSON.stringify({
    ...input,
    ...mapValues(identityBindings, source => identity[source]),
  });
});
