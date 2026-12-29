import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import { selectionCommandPayload } from '@zerospin/core/models/selectionInput';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystem } from '@zerospin/core/system/types';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Schema from 'effect/Schema';
import { expect, vi } from 'vitest';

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

export const deferredAlarm = Date.UTC(2100, 0);

// Keep the real alarm across eviction. A missing alarm still fails runDurableObjectAlarm.
export async function deferAlarms(source: DurableObjectStub) {
  return runInDurableObject(source, (_, { storage }) => {
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
      setAlarm(deferredAlarm),
    );
    return storage.getAlarm();
  });
}

export async function evictArmedSource(source: DurableObjectStub) {
  const before = await runInDurableObject(source, (_, { storage }) =>
    storage.getAlarm(),
  );
  await evictDurableObject(source);
  return { before, after: await deferAlarms(source) };
}

// Repo inspection has no SQL ordering guarantee. Compare queue state in
// enrollment order and admitted commands in destination order.
const orderBy = {
  selections: 'selectionId',
  subscriptions: 'subscriberId',
  selectionAssignments: 'destinationIndex',
  pendingChanges: 'sourceIndex',
  members_profile: undefined,
  teamInvitations_teamInvitation: undefined,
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

export async function recordedReply(key: string) {
  const record = await env.BUCKET.get(key);
  if (!record) expect.fail('Missing selection admission reply for ' + key);
  return record.json();
}

export const decodeSelection = Schema.decodeUnknownSync(
  makeCommandPayloadCodec(selectionCommandPayload),
);
