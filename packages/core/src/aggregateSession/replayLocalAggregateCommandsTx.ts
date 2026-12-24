import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { ITx } from '../drizzle/types.ts';
import { replayAggregateCommandTx } from '../sessionExecution/replayAggregateCommandTx.ts';
import type { IAggregateSessionReplayRequirements } from '../sessionExecution/requirements.ts';

import { aggregateSessionRepoDbConfig } from './aggregateSessionRepoDbConfig.ts';
import type { IAggregateSessionDefinition, ISessionId } from './types.ts';

/** Replay the replica's local predictions in Session order. */
type IProps<
  D extends IAggregateSessionDefinition = IAggregateSessionDefinition,
> = {
  tx: ITx;
  rows: readonly (typeof aggregateSessionRepoDbConfig.tables.commands.codec.Type)[];
  sessionId: ISessionId;
  definition: D;
  standalone?: boolean | undefined;
  aggregateId: string;
  claims: Readonly<Record<string, unknown>>;
};

export function replayLocalAggregateCommandsTx<
  D extends IAggregateSessionDefinition,
>(
  props: IProps<D>,
): Effect.Effect<void, unknown, IAggregateSessionReplayRequirements<D>>;
export function replayLocalAggregateCommandsTx(
  props: IProps,
): Effect.Effect<void, unknown, unknown> {
  return Effect.fn('replayLocalAggregateCommandsTx')(function* (
    props: IProps,
  ): Effect.fn.Return<void, unknown, unknown> {
    const { tx, definition, aggregateId, claims, rows, sessionId } = props;
    const { commands } = aggregateSessionRepoDbConfig.schema;
    for (const command of rows) {
      const contract = definition.contracts[command.commandName];
      if (
        contract === undefined ||
        contract.commandName !== command.commandName
      ) {
        return yield* makeZerospinError('pending-command-contract-missing');
      }
      const inverses = yield* replayAggregateCommandTx({
        standalone: props.standalone,
        tx,
        definition,
        aggregateId,
        claims,
        command: {
          commandName: command.commandName,
          contractVersion: contract.version,
          payload: command.payload,
          aggregateId,
          aggregateName: definition.aggregateName,
          aggregateVersion: definition.aggregateVersion,
          kind: 'actor',
          actorName: definition.actorName,
          actorVersion: definition.actorVersion,
          claims,
          sessionId,
          sessionName: definition.sessionName,
        },
        stagedAt: command.stagingOutcome.completedAt,
      });
      tx.update(commands)
        .set({
          inverseOperations: yield* Schema.encodeEffect(
            aggregateSessionRepoDbConfig.tables.commands.codec.fields
              .inverseOperations,
          )(inverses).pipe(
            mapParseError({
              code: 'invalid-inverse-operation',
              prefix: 'Invalid replay inverses',
            }),
          ),
        })
        .where(eq(commands.sessionIndex, command.sessionIndex))
        .run();
    }
  })(props);
}
