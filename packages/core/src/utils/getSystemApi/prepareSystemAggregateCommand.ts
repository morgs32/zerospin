import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import { DirectSystemAggregateCommandSchema } from '../../contracts/CommandSchema.ts';
import { encodePayload } from '../../contracts/encodePayload.ts';
import { validateCurrentPayload } from '../../contracts/validatePayload.ts';
import type { IInferPayloadInput } from '../../models/types.ts';

export type ISystemAggregateCommandInput<
  RELEASE extends IAnyAggregateRelease,
  NAME extends keyof RELEASE['actors']['system']['contracts'] & string,
> = {
  aggregateId: string;
  contractName: NAME;
  payload: NoInfer<
    IInferPayloadInput<
      RELEASE['actors']['system']['contracts'][NAME]['payload']
    >
  >;
};

/** Freeze immutable invocation input; each execution admits a new command. */
export function prepareSystemAggregateCommand<
  RELEASE extends IAnyAggregateRelease,
  NAME extends keyof RELEASE['actors']['system']['contracts'] & string,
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
      const actor = release.actors.system;
      const contract = actor?.contracts[submitted.contractName];
      if (
        !actor ||
        !Object.hasOwn(actor.contracts, submitted.contractName) ||
        contract === undefined ||
        contract.continues !== undefined ||
        contract.external !== undefined ||
        contract.agentResource !== undefined
      ) {
        return yield* makeZerospinError('administrative-contract-unavailable');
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
        kind: 'actor',
        origin: 'system',
        actorName: 'system',
        actorVersion: actor.version,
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
