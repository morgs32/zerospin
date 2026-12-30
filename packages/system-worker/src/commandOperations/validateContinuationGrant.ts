import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { getCommandOperationDeclarations } from '@zerospin/core/contracts/operationSchema';
import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { executionContracts } from '@zerospin/core/declaration/assembleOwnerContracts';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

/** Only the emitting release can vouch for the authored operation key. A later
 * release can keep the continuation implementation after withdrawing that grant.
 */
export const validateContinuationGrant = Effect.fn('validateContinuationGrant')(
  function* (props: {
    release: IAnyAggregateRelease | IAnyServiceRelease | undefined;
    command: IAggregateCommand | IServiceCommand;
  }) {
    const { release, command } = props;
    if (command.kind !== 'continuation') return;
    const contract =
      release && executionContracts(release)[command.commandName];
    if (
      release === undefined ||
      contract?.version !== command.contractVersion ||
      contract.continues === undefined ||
      contract.continuationCodec === undefined
    ) {
      return yield* makeZerospinError('command-continuation-unregistered');
    }
    if (command.origin === 'external') {
      const external =
        release.external[contract.continues.commandName]?.external;
      if (
        external?.continuation === contract &&
        external.definition === contract.continues
      ) {
        return;
      }
    } else {
      const operations = getCommandOperationDeclarations(
        release,
        command.declaration,
      );
      const { operationKey } = command.declaration;
      const operation = Object.hasOwn(operations ?? {}, operationKey)
        ? operations?.[operationKey]
        : undefined;
      if (
        operation?.operationName === 'command' &&
        operation.continuation === contract &&
        Object.is(operation.contract, contract.continues)
      ) {
        return;
      }
    }
    return yield* makeZerospinError('command-continuation-unregistered');
  },
);
