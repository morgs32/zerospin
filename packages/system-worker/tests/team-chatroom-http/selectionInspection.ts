import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystem } from '@zerospin/core/system/types';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';

import type { IServiceVersionRepo } from '../../src/ServiceVersionRepo/types.ts';

export async function initializeSelectionSystem(system: ISystem) {
  const spec = makeSystemSpec({ system });
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect((await catalog.initialize()).result._tag).toBe('Success');
  return spec;
}

// Repo inspection has no SQL ordering guarantee. Compare queue state in
// enrollment order and admitted commands in destination order.
const orderBy = {
  selections: 'selectionId',
  subscriptions: 'subscriberId',
  selectionAssignments: 'destinationIndex',
  pendingChanges: 'sourceIndex',
  profile: undefined,
};

export async function rows(
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
  tableName: keyof typeof orderBy,
) {
  const { result } = await repo.getRepoTableRows({ tableName });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  const column = orderBy[tableName];
  return column
    ? result.success.rows.toSorted(
        (a, b) => Number(a[column]) - Number(b[column]),
      )
    : result.success.rows;
}
