import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';

import { actorVersionArchiveDbConfig } from '../../src/actorVersionHistory/actorVersionArchive.js';
import {
  aggregateActorArchiveNameUtils as aggregate,
  aggregateActorArchive,
} from '../../src/AggregateActorVersionArchive/aggregateActorArchive.js';
import {
  serviceActorArchiveNameUtils as service,
  serviceActorArchive,
} from '../../src/ServiceActorVersionArchive/serviceActorArchive.js';

const provision = makeProvisionedInMemorySqljsDb({
  dbConfig: actorVersionArchiveDbConfig,
});
const actor = {
  systemId: 'shop',
  actorName: 'member',
  actorVersion: 1,
  identity: { name: 'alice', tenant: 'a/b' },
};
const team = {
  ...actor,
  aggregateName: 'team',
  aggregateId: 'red',
  aggregateVersion: 2,
};
const orders = { ...actor, serviceName: 'orders', serviceVersion: 2 };

it.effect(
  'addresses immutable ranges by verified identity, version pair and first position',
  () =>
    Effect.gen(function* () {
      const a = { ...team, firstAggregateIndex: 4 };
      const s = { ...orders, firstServiceIndex: 4 };
      const aName = yield* aggregate.makeName(a);
      const sName = yield* service.makeName(s);
      expect(yield* aggregate.parseName(aName)).toEqual(a);
      expect(yield* service.parseName(sName)).toEqual(s);
    }),
);

const publication = {
  id: 'cmd_four',
  commandName: 'add',
  dispositionChainHash: 'a'.repeat(64),
  delta: { upserted: [], deleted: [] },
  commandResolution: null,
} as const;
const resolution = {
  claims: { identity: actor.identity },
  pushIndex: 1,
  nodeId: 'phone',
  sessionName: 'web',
  failure: null,
};

it.effect(
  'preserves an exact Aggregate publication pair across a lost Archive reply and restart',
  () =>
    Effect.gen(function* () {
      const props = {
        db: yield* provision,
        key: { ...team, firstAggregateIndex: 4 },
        activate: async () => {},
      };
      const fourth = {
        ...publication,
        aggregateIndex: 4,
        commandResolution: {
          ...resolution,
          claims: { ...resolution.claims, aggregateId: 'red' },
        },
      };
      const fifth = {
        ...publication,
        aggregateIndex: 5,
        id: 'cmd_five',
      } as const;
      const delivery = { sourceKey: team, commands: [fourth, fifth] };
      const wrongOwner = { ...fourth, commandResolution: resolution };
      expect(
        yield* Effect.flip(
          aggregateActorArchive(props).appendExposedCommands({
            sourceKey: team,
            commands: [wrongOwner],
          }),
        ),
      ).toMatchObject({ code: 'node-recovery-caller-mismatch' });
      yield* aggregateActorArchive(props).appendExposedCommands(delivery);
      const archive = aggregateActorArchive(props);
      yield* archive.appendExposedCommands(delivery);
      const cursor = {
        afterAggregateIndex: 3,
        throughAggregateIndex: 5,
        limit: 1,
      };
      expect((yield* archive.getPage(cursor)).commands).toEqual([fourth]);
      expect(
        (yield* archive.getPage({ ...cursor, afterAggregateIndex: 4 }))
          .commands,
      ).toEqual([fifth]);
    }),
);

const openOrdersArchive = Effect.map(provision, db =>
  serviceActorArchive({
    db,
    key: { ...orders, firstServiceIndex: 4 },
    activate: async () => {},
  }),
);

it.effect(
  'refuses the wrong Service identity, version, gaps and contradictory retries without changing archived rows',
  () =>
    Effect.gen(function* () {
      const archive = yield* openOrdersArchive;
      const fourth = {
        ...publication,
        serviceIndex: 4,
        commandResolution: resolution,
      };
      const fifth = {
        ...publication,
        serviceIndex: 5,
        id: 'cmd_five',
      } as const;
      for (const sourceKey of [
        { ...orders, serviceVersion: 3 },
        { ...orders, identity: { name: 'bob' } },
      ]) {
        expect(
          yield* Effect.flip(
            archive.appendExposedCommands({ sourceKey, commands: [fourth] }),
          ),
        ).toMatchObject({ code: 'projection-history-source-mismatch' });
      }
      const sourceKey = orders;
      const wrongOwner = {
        ...fourth,
        commandResolution: {
          ...resolution,
          claims: { identity: { name: 'bob' } },
        },
      };
      expect(
        yield* Effect.flip(
          archive.appendExposedCommands({ sourceKey, commands: [wrongOwner] }),
        ),
      ).toMatchObject({ code: 'node-recovery-caller-mismatch' });
      for (const commands of [
        [fifth],
        [{ ...fourth, serviceIndex: 3 }],
        [fourth, { ...fifth, serviceIndex: 6 }],
        [{ ...fourth, serviceIndex: 68 }],
      ]) {
        expect(
          yield* Effect.flip(
            archive.appendExposedCommands({ sourceKey, commands }),
          ),
        ).toMatchObject({ code: 'exposed-command-index-gap' });
      }
      const cursor = { afterServiceIndex: 3, throughServiceIndex: 5, limit: 2 };
      expect((yield* archive.getPage(cursor)).commands).toEqual([]);
      yield* archive.appendExposedCommands({ sourceKey, commands: [fourth] });
      expect(
        yield* Effect.flip(
          archive.appendExposedCommands({
            sourceKey,
            commands: [{ ...fourth, commandResolution: null }],
          }),
        ),
      ).toMatchObject({ code: 'exposed-command-conflict' });
      expect((yield* archive.getPage(cursor)).commands).toEqual([fourth]);
    }),
);

it.effect('limits Archive reads by byte size and validates replay bounds', () =>
  Effect.gen(function* () {
    const archive = yield* openOrdersArchive;
    const large = {
      ...publication,
      delta: {
        deleted: [{ modelName: 'note', id: 'x'.repeat(550000) }],
        upserted: [],
      },
    };
    const fourth = { ...large, serviceIndex: 4 };
    const fifth = { ...large, serviceIndex: 5, id: 'cmd_five' } as const;
    yield* archive.appendExposedCommands({
      sourceKey: orders,
      commands: [fourth, fifth],
    });
    const page = { afterServiceIndex: 3, throughServiceIndex: 5, limit: 2 };
    expect(
      (yield* archive.getPage(page)).commands.map(row => row.serviceIndex),
    ).toEqual([4]);
    for (const change of [
      { afterServiceIndex: 6 },
      { limit: 0 },
      { limit: 65 },
    ]) {
      expect(
        yield* Effect.flip(archive.getPage({ ...page, ...change })),
      ).toMatchObject({ code: 'session-replay-cursor-invalid' });
    }
  }),
);
