import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';

import { connectionLocks } from '../../src/actorSocket/connectionLocks.js';
import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.js';

it.effect(
  'binds a recovered lock to the installed admission, versions and exact subset',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: actorChainDbConfig,
      });
      const locks = connectionLocks(db);
      const admission = {
        ownerVersion: 1,
        actorVersion: 2,
        sessionName: 'reader',
        claims: { identity: { user: 'alice' }, claims: {} },
        issuedNodeId: null,
      };
      const lock = { modelNames: ['note'], contractVersions: { write: 1 } };
      const state = yield* locks.install({ id: 'socket', admission, lock });
      const recovered = connectionLocks(db);
      expect(recovered.read('socket', structuredClone(state))).toEqual(lock);
      expect(
        recovered.read('socket', { ...state, ownerVersion: 2 }),
      ).toBeNull();
      expect(
        recovered.read('socket', { ...state, sessionName: 'writer' }),
      ).toBeNull();
      const row = yield* actorChainDbConfig.tables.connectionLocks.encodeRow({
        connectionId: 'socket',
        ownerVersion: 1,
        actorVersion: 2,
        ...lock,
        modelNames: ['note', 'private'],
      });
      db.update(actorChainDbConfig.schema.connectionLocks).set(row).run();
      expect(recovered.read('socket', state)).toBeNull();
      recovered.remove('socket');
      expect(recovered.read('socket', state)).toBeNull();
    }),
);
