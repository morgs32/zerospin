import {
  decodeCommandOutcomeColumns,
  encodeCommandOutcomeColumns,
} from '@zerospin/core/contracts/commandOutcomeColumns';
import type { ICommandResolution } from '@zerospin/core/contracts/CommandResolutionSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  actorChainDbConfig,
  commandResolutions,
  exposedCommands,
} from './actorChainDbConfig.js';

export type IActorVersion = { ownerVersion: number; actorVersion: number };
export type IActorRow = Omit<
  typeof exposedCommands.codec.Type,
  keyof IActorVersion
> & {
  commandResolution: ICommandResolution | null;
};

const {
  exposedCommands: commands,
  commandResolutions: resolutions,
  historyHeads,
  resolutionPositions,
} = actorChainDbConfig.schema;

export function versionFilter(
  table:
    | typeof commands
    | typeof resolutions
    | typeof historyHeads
    | typeof resolutionPositions,
  version: IActorVersion,
) {
  return and(
    eq(table.ownerVersion, version.ownerVersion),
    eq(table.actorVersion, version.actorVersion),
  );
}

export function appendActorRow(
  tx: ITx,
  version: IActorVersion,
  row: IActorRow,
) {
  return Effect.gen(function* () {
    const { commandResolution, ...command } = row;
    tx.insert(commands)
      .values(yield* exposedCommands.encodeRow({ ...command, ...version }))
      .run();
    if (commandResolution) {
      const { outcome, ...recipient } = commandResolution;
      tx.insert(resolutions)
        .values(
          yield* commandResolutions.encodeRow({
            ...recipient,
            ...encodeCommandOutcomeColumns(outcome),
            ...version,
            ownerIndex: row.ownerIndex,
          }),
        )
        .run();
    }
  }).pipe(
    mapParseError({
      code: 'exposed-command-invalid',
      prefix: 'Invalid selected command',
    }),
  );
}

export function readActorRow(
  db: Pick<IDb, 'select'>,
  version: IActorVersion,
  ownerIndex: number,
): IActorRow | undefined {
  const row = db
    .select({ command: commands, resolution: resolutions })
    .from(commands)
    .leftJoin(
      resolutions,
      and(
        versionFilter(resolutions, version),
        eq(resolutions.ownerIndex, commands.ownerIndex),
      ),
    )
    .where(
      and(
        versionFilter(commands, version),
        eq(commands.ownerIndex, ownerIndex),
      ),
    )
    .get();
  if (!row) return;
  const {
    ownerVersion: _owner,
    actorVersion: _actor,
    ...command
  } = Effect.runSync(exposedCommands.decodeRow(row.command));
  if (!row.resolution) return { ...command, commandResolution: null };
  const {
    ownerVersion: _release,
    actorVersion: _version,
    ownerIndex: _index,
    disposition,
    result,
    finalizedAt,
    ...recipient
  } = Effect.runSync(commandResolutions.decodeRow(row.resolution));
  const outcome = decodeCommandOutcomeColumns({
    disposition,
    result,
    finalizedAt,
  });
  if (outcome === null) throw makeZerospinError('exposed-command-invalid');
  return { ...command, commandResolution: { ...recipient, outcome } };
}

/** Strip the private resolution before exposing a row, even when every model is admitted. */
export function selectedCommand(row: IActorRow, modelNames: readonly string[]) {
  const { ownerIndex, id, commandName, dispositionChainHash, delta } = row;
  const visible = ({ modelName }: { modelName: string }) =>
    modelNames.includes(modelName);
  return {
    ownerIndex,
    id,
    commandName,
    dispositionChainHash,
    failure: null,
    delta: {
      upserted: delta.upserted.filter(visible),
      deleted: delta.deleted.filter(visible),
    },
  };
}
