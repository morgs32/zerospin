import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { getOperationLeaves } from '../contracts/operationSchema.ts';
import type { ICommand } from '../contracts/types.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import { getByKeyOrThrow } from '../utils/getByKeyOrThrow.ts';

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
  const actor = release.actors.system;
  if (!actor) return yield* makeZerospinError('authorization-command-invalid');
  const contract = yield* getByKeyOrThrow({
    record: actor.contracts,
    key: command.commandName,
    recordKind: 'System grants',
  });
  if (contract.version !== command.contractVersion) {
    return yield* makeZerospinError({
      code: 'authorization-command-invalid',
      message: `Contract ${command.commandName}@${command.contractVersion} is not registered on this release`,
    });
  }
  if (contract.external !== undefined) {
    return yield* makeZerospinError('authorization-command-external');
  }
  if (
    contract.claims !== undefined ||
    getOperationLeaves(contract.operations).some(
      operation =>
        operation.operationName === 'external' &&
        (release.external[operation.contractName]?.version !==
          operation.contractVersion ||
          release.external[operation.contractName]?.external?.definition
            .externalOperation !== operation ||
          release.external[operation.contractName]?.claims !== undefined),
    )
  ) {
    return yield* makeZerospinError('authorization-command-claims-required');
  }
  return {
    command: {
      ...command,
      kind: 'actor' as const,
      origin: 'system' as const,
      actorName: 'system' as const,
      actorVersion: actor.version,
    },
    contract,
  };
});
