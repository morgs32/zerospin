import { describe, expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { actorVersionArchiveDbConfig } from '../../src/actorVersionHistory/actorVersionArchive.js';
import {
  aggregateActorArchiveNameUtils as aggregate,
  aggregateActorArchive,
} from '../../src/AggregateActorExposedArchive/aggregateActorArchive.js';
import {
  serviceActorArchiveNameUtils as service,
  serviceActorArchive,
} from '../../src/ServiceActorExposedArchive/serviceActorArchive.js';

describe('Actor version Archives', () => {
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
    outcome: {
      _tag: 'Success' as const,
      success: { order: 17 },
      finalizedAt: new Date(123),
    },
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
        const rejected = yield* Effect.exit(
          aggregateActorArchive(props).appendExposedCommands({
            sourceKey: team,
            commands: [wrongOwner],
          }),
        );
        expect(Exit.findError(rejected)).toMatchObject({
          success: { code: 'node-recovery-caller-mismatch' },
        });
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

  const fourthOrder = {
    ...publication,
    serviceIndex: 4,
    commandResolution: resolution,
  };
  const fifthOrder = {
    ...publication,
    serviceIndex: 5,
    id: 'cmd_five',
  } as const;
  const cursor = { afterServiceIndex: 3, throughServiceIndex: 5, limit: 2 };
  const sourceMismatch = 'projection-history-source-mismatch';
  const gap = 'exposed-command-index-gap';

  for (const { reason, sourceKey = orders, commands, code } of [
    {
      reason: 'a different release',
      sourceKey: { ...orders, serviceVersion: 3 },
      commands: [fourthOrder],
      code: sourceMismatch,
    },
    {
      reason: 'another identity',
      sourceKey: { ...orders, identity: { name: 'bob' } },
      commands: [fourthOrder],
      code: sourceMismatch,
    },
    {
      reason: 'a foreign resolution',
      commands: [
        {
          ...fourthOrder,
          commandResolution: {
            ...resolution,
            claims: { identity: { name: 'bob' } },
          },
        },
      ],
      code: 'node-recovery-caller-mismatch',
    },
    { reason: 'a missing first command', commands: [fifthOrder], code: gap },
    {
      reason: 'a command before the range',
      commands: [{ ...fourthOrder, serviceIndex: 3 }],
      code: gap,
    },
    {
      reason: 'a skipped position',
      commands: [fourthOrder, { ...fifthOrder, serviceIndex: 6 }],
      code: gap,
    },
    {
      reason: 'a command beyond the range',
      commands: [{ ...fourthOrder, serviceIndex: 68 }],
      code: gap,
    },
  ]) {
    it.effect(
      `refuses ${reason} without retaining a partial Service page`,
      () =>
        Effect.gen(function* () {
          const archive = yield* openOrdersArchive;
          const rejected = yield* Effect.exit(
            archive.appendExposedCommands({ sourceKey, commands }),
          );
          expect(Exit.findError(rejected)).toMatchObject({ success: { code } });
          expect((yield* archive.getPage(cursor)).commands).toEqual([]);
        }),
    );
  }
  it.effect('preserves a Service resolution after a contradictory retry', () =>
    Effect.gen(function* () {
      const archive = yield* openOrdersArchive;
      yield* archive.appendExposedCommands({
        sourceKey: orders,
        commands: [fourthOrder],
      });
      const rejected = yield* Effect.exit(
        archive.appendExposedCommands({
          sourceKey: orders,
          commands: [{ ...fourthOrder, commandResolution: null }],
        }),
      );
      expect(Exit.findError(rejected)).toMatchObject({
        success: { code: 'exposed-command-conflict' },
      });
      expect((yield* archive.getPage(cursor)).commands).toEqual([fourthOrder]);
    }),
  );

  it.effect('limits Archive reads by byte size', () =>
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
    }),
  );
  for (const { reason, change } of [
    { reason: 'inverted positions', change: { afterServiceIndex: 6 } },
    { reason: 'a zero limit', change: { limit: 0 } },
    { reason: 'an oversized limit', change: { limit: 65 } },
  ]) {
    it.effect(`rejects an Archive cursor with ${reason}`, () =>
      Effect.gen(function* () {
        const archive = yield* openOrdersArchive;
        const rejected = yield* Effect.exit(
          archive.getPage({ ...cursor, ...change }),
        );
        expect(Exit.findError(rejected)).toMatchObject({
          success: { code: 'session-replay-cursor-invalid' },
        });
      }),
    );
  }
});
