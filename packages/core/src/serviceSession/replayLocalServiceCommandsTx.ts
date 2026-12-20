import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { ITx } from '../drizzle/types.ts';
import { replayServiceCommandTx } from '../sessionExecution/replayServiceCommandTx.ts';
import type { IServiceSessionReplayRequirements } from '../sessionExecution/requirements.ts';

import { serviceSessionRepoDbConfig } from './serviceSessionRepoTables.ts';
import type { IServiceSessionDefinition } from './types.ts';

/** Replay only this replica's originals not covered by its installed Node view. */
type IProps<D extends IServiceSessionDefinition = IServiceSessionDefinition> = {
  tx: ITx;
  rows: readonly (typeof serviceSessionRepoDbConfig.schema.commands.$inferSelect)[];
  definition: D;
  encodedClaims: Readonly<Record<string, unknown>>;
};

export function replayLocalServiceCommandsTx<
  D extends IServiceSessionDefinition,
>(
  props: IProps<D>,
): Effect.Effect<void, unknown, IServiceSessionReplayRequirements<D>>;
export function replayLocalServiceCommandsTx(
  props: IProps,
): Effect.Effect<void, unknown, unknown> {
  return Effect.fn('replayLocalServiceCommandsTx')(function* (
    props: IProps,
  ): Effect.fn.Return<void, unknown, unknown> {
    const { tx, definition, encodedClaims, rows } = props;
    const { commands } = serviceSessionRepoDbConfig.schema;
    for (const row of rows) {
      const command = yield* serviceSessionRepoDbConfig.tables.commands
        .decodeRow(row)
        .pipe(
          mapParseError({
            code: 'node-command-preparation-failed',
            prefix: 'Invalid retained Service command',
          }),
        );
      const contract = definition.contracts[command.commandName];
      if (
        contract === undefined ||
        contract.commandName !== command.commandName
      ) {
        return yield* makeZerospinError('pending-command-contract-missing');
      }
      const inverses = yield* replayServiceCommandTx({
        tx,
        definition,
        claims: encodedClaims,
        command: {
          commandName: command.commandName,
          contractVersion: contract.version,
          payload: command.payload,
          serviceName: definition.serviceName,
          kind: 'actor',
          actorName: definition.actorName,
          actorVersion: definition.actorVersion,
          claims: encodedClaims,
          sessionName: definition.sessionName,
        },
        stagedAt: command.stagingOutcome.completedAt,
      });
      tx.update(commands)
        .set({
          inverseOperations: yield* Schema.encodeEffect(
            serviceSessionRepoDbConfig.tables.commands.codec.fields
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
