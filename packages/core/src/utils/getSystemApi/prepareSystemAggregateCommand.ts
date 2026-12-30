import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { DirectSystemAggregateCommandSchema } from '../../contracts/CommandSchema.ts';
import { encodePayload } from '../../contracts/encodePayload.ts';
import { isOrdinaryContract } from '../../contracts/make/constructContractRelease.ts';
import { validateCurrentPayload } from '../../contracts/validatePayload.ts';
import { isTrustedCommandName } from '../../declaration/trustedCommandName.ts';
import type { IInferPayloadInput } from '../../models/types.ts';

export type ISystemAggregateCommandInput<
  RELEASE extends IAnyAggregateRelease,
  NAME extends keyof RELEASE['contracts'] & string,
> = {
  aggregateId: string;
  contractName: NAME;
  payload: NoInfer<IInferPayloadInput<RELEASE['contracts'][NAME]['payload']>>;
};

/** Freeze immutable invocation input; each execution admits a new command. */
export function prepareSystemAggregateCommand<
  RELEASE extends IAnyAggregateRelease,
  NAME extends keyof RELEASE['contracts'] & string,
>(release: RELEASE, input: ISystemAggregateCommandInput<RELEASE, NAME>) {
  return Effect.runSyncExit(
    Effect.gen(function* () {
      const submitted = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          aggregateId: Schema.NonEmptyString,
          contractName: Schema.String,
          payload: Schema.Unknown,
        }),
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'system-command-input-invalid',
          prefix: 'Invalid administrative command input',
        }),
      );
      const contract = release.contracts[submitted.contractName];
      if (
        !Object.hasOwn(release.contracts, submitted.contractName) ||
        contract === undefined ||
        !isOrdinaryContract(contract) ||
        !isTrustedCommandName(submitted.contractName)
      ) {
        return yield* makeZerospinError('administrative-contract-unavailable');
      }
      if (
        submitted.payload === null ||
        typeof submitted.payload !== 'object' ||
        Array.isArray(submitted.payload) ||
        (Object.keys(contract.payload).length === 0 &&
          Object.keys(submitted.payload).length > 0)
      ) {
        return yield* makeZerospinError('validate-command-payload-failed');
      }
      const decodedPayload = yield* validateCurrentPayload(
        contract,
        submitted.payload,
      );
      const payload = yield* encodePayload(contract, {
        version: contract.version,
        payload: decodedPayload,
      });
      const command = yield* Schema.encodeEffect(
        DirectSystemAggregateCommandSchema,
      )({
        aggregateId: submitted.aggregateId,
        aggregateName: release.name,
        aggregateVersion: release.version,
        commandName: contract.commandName,
        contractVersion: contract.version,
        payload,
        kind: 'system',
        origin: 'system',
      }).pipe(
        mapParseError({
          code: 'system-command-encode-failed',
          prefix: 'Cannot encode administrative command',
        }),
      );
      return Object.freeze(command);
    }),
  );
}
