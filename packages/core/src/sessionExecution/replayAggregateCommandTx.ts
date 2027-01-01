import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getAggregateSessionContract } from '../aggregateSession/executionDefinition.ts';
import type { IAggregateSessionDefinition } from '../aggregateSession/types.ts';
import { decodeAndAdaptPayload } from '../contracts/decodeAndAdaptPayload/decodeAndAdaptPayload.ts';
import {
  evaluatePreparedContract,
  isOrdinaryContract,
} from '../contracts/make/constructContractRelease.ts';
import { makeContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import { prepareAggregateInvocation } from '../contracts/prepare/prepareAggregateInvocation.ts';
import type { IAggregateSessionSubmissionInput } from '../contracts/types.ts';
import type { ITx } from '../drizzle/types.ts';
import type { IInverseOperation } from '../models/InverseOperationSchema.ts';

import { replayOptimisticCommandTx } from './replayOptimisticCommandTx.ts';
import type { IAggregateSessionReplayRequirements } from './requirements.ts';

/** Reevaluate captured Aggregate input without creating a command or an outcome. */
type IProps<
  D extends IAggregateSessionDefinition = IAggregateSessionDefinition,
> = {
  tx: ITx;
  definition: D;
  standalone?: boolean | undefined;
  command: IAggregateSessionSubmissionInput<{
    commandName: string;
    contractVersion: number;
    payload: string;
  }>;
  aggregateId: string;
  claims: Readonly<Record<string, unknown>> | undefined;
  stagedAt: Date;
};

export function replayAggregateCommandTx<D extends IAggregateSessionDefinition>(
  props: IProps<D>,
): Effect.Effect<
  IInverseOperation[] | null,
  unknown,
  IAggregateSessionReplayRequirements<D>
>;
export function replayAggregateCommandTx(
  props: IProps,
): Effect.Effect<IInverseOperation[] | null, unknown, unknown> {
  return Effect.fn('replayAggregateCommandTx')(function* (
    props: IProps,
  ): Effect.fn.Return<IInverseOperation[] | null, unknown, unknown> {
    const {
      tx,
      definition,
      command,
      aggregateId,
      stagedAt,
      claims: inputClaims,
    } = props;
    if (command.aggregateId !== aggregateId) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    const contract = getAggregateSessionContract(
      definition,
      command.commandName,
    );
    if (
      contract === undefined ||
      contract.commandName !== command.commandName ||
      contract.version !== command.contractVersion ||
      !isOrdinaryContract(contract)
    ) {
      return yield* makeZerospinError('pending-command-contract-missing');
    }
    if ('claimsSchema' in definition) {
      yield* Schema.decodeUnknownEffect(definition.claimsSchema)(inputClaims, {
        onExcessProperty: 'error',
      });
    }
    const payload = yield* decodeAndAdaptPayload(contract, { command });
    const { models, serviceModels } = definition;
    return yield* replayOptimisticCommandTx({
      tx,
      standaloneSession: props.standalone ? definition : undefined,
      contract,
      appliedAt: stagedAt,
      evaluate: tx =>
        Effect.gen(function* () {
          const invocation = yield* prepareAggregateInvocation({
            contract,
            command: { ...command, payload },
          });
          return yield* evaluatePreparedContract(
            invocation,
            makeContractReadDb({ db: tx, models, serviceModels }),
          );
        }),
    });
  })(props);
}
