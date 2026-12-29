import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import * as Effect from 'effect/Effect';
import { expect, it, onTestFinished, vi } from 'vitest';

import { createNativeSystem } from '../src/createNativeSystem.ts';
import * as native from '../src/openNativeSqlite.ts';

import { nativeSqliteFile } from './nativeSqliteFile.ts';

const account = makeAggregate({
  definition: defineAggregate({ name: 'account' }),
  version: 1,
  models: {},
  actors: {
    system: makeActor({
      definition: defineAggregateActor({ name: 'system' }),
      version: 1,
      db: makeQueryDbVersion({ models: {} }),
      selections: {},
      contracts: {
        receiveCommand: makeContract({
          definition: defineAggregateContract('receiveCommand'),
          version: 1,
          payload: {},
          program: () => Effect.void,
        }),
      },
    }),
  },
});
const system = makeSystem({
  name: 'native',
  aggregates: { account: { releases: { 1: account } } },
  services: {},
});

it.each([
  { when: 'before preflight', opens: [true] },
  { when: 'before writable open', opens: [true, false] },
])(
  'rejects unversioned Native System history $when with no registered Chains',
  async ({ when, opens }) => {
    const catalog = await nativeSqliteFile();
    const opened = vi
      .spyOn(native, 'openNativeSqlite')
      .mockReturnValue(catalog);
    const exists = vi
      .spyOn(native, 'nativeSqliteExists')
      .mockReturnValue(false);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const first = createNativeSystem(system);
    first.initialize({ systemId: 'sys_native', requireExistingStorage: false });
    first.dispose();

    exists.mockReturnValue(true);
    let before: Uint8Array | undefined;
    const loseMarker = () => {
      catalog.sqlite3.exec(catalog.db, 'PRAGMA user_version = 0');
      before = catalog.sqlite3.serialize(catalog.db, 'main');
    };
    if (when === 'before preflight') loseMarker();
    opened.mockClear();
    opened.mockImplementation((_name, options) => {
      if (!options?.readOnly) loseMarker();
      return catalog;
    });
    const candidate = createNativeSystem(system);
    expect(() =>
      candidate.initialize({
        systemId: 'sys_native',
        requireExistingStorage: true,
      }),
    ).toThrow('Native System command outcome storage is incompatible');
    expect(opened.mock.calls.map(([, options]) => options?.readOnly)).toEqual(
      opens,
    );
    expect(catalog.sqlite3.serialize(catalog.db, 'main')).toEqual(before);
  },
);
