import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { isOrdinaryContract } from '../contracts/make/constructContractRelease.ts';
import { getOperationLeaves } from '../contracts/operationSchema.ts';
import type { ICommand } from '../contracts/types.ts';
import { isTrustedCommandName } from '../declaration/trustedCommandName.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

export const resolveInitializationCommand = Effect.fn(
  'resolveInitializationCommand',
)(function* (props: {
  release: IAnyAggregateRelease | IAnyServiceRelease;
  requested: Omit<ICommand, 'id'>;
}) {
  const { release, requested } = props;
  const command = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      commandName: Schema.String,
      contractVersion: VersionSchema,
      payload: Schema.Unknown,
    }),
  )(requested, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'authorization-command-invalid',
      prefix: 'Invalid authorization command',
    }),
  );
  const contract = Object.hasOwn(release.contracts, command.commandName)
    ? release.contracts[command.commandName]
    : undefined;
  if (
    !contract ||
    contract.commandName !== command.commandName ||
    contract.version !== command.contractVersion ||
    !isTrustedCommandName(command.commandName)
  ) {
    return yield* makeZerospinError({
      code: 'authorization-command-invalid',
      message: `Contract ${command.commandName}@${command.contractVersion} is not registered on this release`,
    });
  }
  if (contract.external !== undefined) {
    return yield* makeZerospinError('authorization-command-external');
  }
  if (!isOrdinaryContract(contract)) {
    return yield* makeZerospinError('authorization-command-invalid');
  }
  if (
    getOperationLeaves(contract.operations).some(
      operation =>
        operation.operationName === 'external' &&
        (release.external[operation.contractName]?.version !==
          operation.contractVersion ||
          release.external[operation.contractName]?.external?.definition
            .externalOperation !== operation),
    )
  ) {
    return yield* makeZerospinError('authorization-command-external');
  }
  return {
    command: {
      ...command,
      kind: 'system' as const,
      origin: 'system' as const,
    },
    contract,
  };
});
