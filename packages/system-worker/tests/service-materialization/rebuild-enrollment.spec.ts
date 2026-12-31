import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { assert, vi } from 'vitest';

import { ServiceVersionChains } from '../../src/repoServices/ServiceVersionChains.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { applyServiceMembership } from '../../src/ServiceChain/enrollServiceReleases/enrollServiceReleases.ts';
import { readReplayCommandsPage } from '../../src/ServiceChain/readReplayCommandsPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';

vi.mock('../../src/ServiceVersionRepo/getServiceVersionRepo.js', () => ({
  getServiceVersionRepo: () => Effect.die('Suffix should still be local'),
}));

it.effect(
  'freezes a Service rebuild at admission and keeps its suffix after predecessor publication',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: serviceChainDbConfig,
      });
      const { replaySubscribers, actorCommandOutbox, commands } =
        serviceChainDbConfig.schema;
      const releases = [{ version: 1 }, { version: 2, rebuildFrom: 1 }];
      const key = { systemId: 'test', serviceName: 'reservations' };
      const input = {
        serviceName: key.serviceName,
        serviceVersion: 1,
        origin: 'direct',
        actorName: 'reader',
        claims: { identity: { userId: 'alice' }, claims: {} },
        actorVersion: 1,
        commandName: 'reserve',
        contractVersion: 1,
        payload: '{}',
      } as const;

      // V1 has not finalized command 1 when V2 enrolls.
      const prefix = db.transaction(tx =>
        Effect.runSync(appendServiceCommand(tx, input)),
      );
      db.transaction(tx => applyServiceMembership(tx, releases));
      const suffix = db.transaction(tx =>
        Effect.runSync(appendServiceCommand(tx, input)),
      );
      for (const command of [prefix, suffix]) {
        assert(command.origin === 'direct');
        recordOriginalCommandOutcomeTx(
          db,
          [command.serviceIndex],
          [
            {
              ...command,
              actorAccess: { _tag: 'Authorized', access: {} },
              outcome: {
                _tag: 'Success',
                success: null,
                finalizedAt: new Date(0),
              },
              dispositionChainHash: 'a'.repeat(64),
              operations: [],
            },
          ],
          key,
        );
      }
      const originals = () => db.select().from(actorCommandOutbox).all();
      const pending = originals();
      expect(pending).toHaveLength(2);

      // Re-enrollment must not let V1's progress compact command 2 before V2 receives it.
      db.transaction(tx => {
        tx.update(replaySubscribers)
          .set({ acknowledgedServiceIndex: 2 })
          .where(eq(replaySubscribers.serviceVersion, 1))
          .run();
        applyServiceMembership(tx, releases);
      });
      expect(db.select().from(commands).all()).toMatchObject([
        { id: suffix.id },
      ]);
      expect(
        yield* readReplayCommandsPage(db, key, { afterIndex: 1 }).pipe(
          Effect.provideService(ServiceVersionChains, {
            getRepo: () => Effect.die('Suffix should still be local'),
          }),
        ),
      ).toMatchObject({
        lastIndex: 2,
        rows: [{ index: 2, row: { id: suffix.id } }],
      });
      expect(originals()).toEqual(pending);
    }),
);
