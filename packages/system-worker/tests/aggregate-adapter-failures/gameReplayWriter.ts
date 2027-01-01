import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { System } from '@zerospin/core/system/System';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- This fixture exercises the authored Game release.
import { ChooseComputerMove } from '../../../../examples/tic-tac-toe/src/chooseComputerMove.ts';
import type { IAdmittedAggregateCommand } from '../../src/AggregateChain/types.ts';
import { decodeAggregateEvaluatedCommandRow } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import { requireAuthoredWorkerConfig } from '../../src/workerConfiguration/workerConfiguration.ts';

import { system } from './system.ts';

export class GameReplayWriter extends AggregateVersionRepo {
  replaySavedPosition(input: {
    commands: IEvaluatedAggregateCommand[];
    save: IAdmittedAggregateCommand;
  }) {
    const { db, schema, key } = this;
    const { commitWithRecovery } = this.repoAlarms;
    const release = system.aggregates.game.releases[3];
    const gameRows = makeDrizzleSchemaFromTable(release.models.game.table);
    const positions = makeDrizzleSchemaFromTable(
      release.models.savedPosition.table,
    );
    return requireAuthoredWorkerConfig().managedRuntime.runPromise(
      Effect.gen(function* () {
        const commands: IEvaluatedAggregateCommand[] = [];
        const duplicates: IEvaluatedAggregateCommand[] = [];
        for (const command of input.commands) {
          const {
            operations: _operations,
            dispositionChainHash: _hash,
            ...row
          } = command;
          const replay = {
            row,
            commitWithRecovery,
            aggregateRelease: release,
            key,
            mode: 'replay' as const,
            retainedCommand: null,
          };
          const evaluated = yield* materializeCommandTx(db, replay);
          if (evaluated) commands.push(evaluated);
          const duplicate = yield* materializeCommandTx(db, replay);
          if (duplicate) duplicates.push(duplicate);
        }

        const resources = db.select().from(gameRows).all();
        const head = db.select().from(schema.materializationHead).all();
        const retained = db.select().from(positions).get();
        const publication = yield* Effect.forEach(
          db.select().from(schema.aggregateVersionChainOutbox).all(),
          row =>
            aggregateVersionRepoDbConfig.tables.aggregateVersionChainOutbox
              .decodeRow(row)
              .pipe(Effect.flatMap(decodeAggregateEvaluatedCommandRow)),
        );
        const updated = yield* materializeCommandTx(db, {
          row: input.save,
          commitWithRecovery,
          aggregateRelease: release,
          key,
          mode: 'original',
        });
        return {
          commands,
          duplicates,
          resources,
          head,
          retained,
          publication,
          updated,
          positions: db.select().from(positions).all(),
        };
      }).pipe(
        Effect.provideService(System, system),
        Effect.provideService(ChooseComputerMove, () =>
          Effect.die(new Error('Replay requested a new computer move')),
        ),
      ),
    );
  }
}
