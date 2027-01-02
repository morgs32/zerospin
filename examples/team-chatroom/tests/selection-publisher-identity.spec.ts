import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the VersionRepo enrollment and materialization transactions together. */
import { captureSelectionChanges } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/captureSelectionChanges.ts';
import {
  subscribeAggregateSelection,
  subscribeServiceSelection,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionEnrollment.ts';
import { selectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { profile } from './selection/profileV1.ts';

describe('Publisher selection identity', () => {
  function* openPublisherDb() {
    return yield* openHarnessDb(
      makeResourceDbConfig({
        models: { profile },
        otherTables: selectionDbConfig.tables,
      }),
    );
  }

  const updateSelectedRows = makeTx('updateSelectedRows')(function* (
    tx,
    release: Parameters<typeof captureSelectionChanges>[0]['release'],
  ) {
    const capture = yield* captureSelectionChanges({
      tx,
      release,
      sourceIndex: 1,
    });
    tx.update(profile.drizzleSchema)
      .set({ updatedAt: new Date(2) })
      .run();
    yield* capture;
  });

  const { pendingBaselines, pendingChanges, subscriptions } =
    selectionDbConfig.schema;

  const cases = [
    { label: 'Service name', family: 'aggregate' },
    { label: 'Aggregate name and ID', family: 'service' },
  ] as const;

  it.effect.each(cases)('keys snapshots and updates by $label', ({ family }) =>
    Effect.gen(function* () {
      const modelDb = sdk.makeQueryDbVersion({ models: { profile } });
      const aggregate = sdk.defineAggregate({ name: 'organization' });
      const service = sdk.defineService({ name: 'directory' });
      const source = {
        systemId: 'publisher-identity',
        aggregateName: 'organization',
        aggregateVersion: 1,
        aggregateId: 'acme',
        serviceName: 'directory',
        serviceVersion: 1,
      };
      const db = yield* openPublisherDb();
      const query = {
        db,
        commitWithRecovery: identity,
        readSourceIndex: () => 0,
        activate: async () => {},
      };
      const check = Effect.fn(function* (
        routes: ReadonlyArray<{ key: string; rowId: `pro_${string}` }>,
        release: Parameters<typeof captureSelectionChanges>[0]['release'],
      ) {
        expect(db.select().from(pendingBaselines).all()).toHaveLength(
          routes.length,
        );
        yield* updateSelectedRows(db, release);
        expect(db.select().from(pendingChanges).all()).toHaveLength(
          routes.length,
        );
        for (const { key, rowId } of routes) {
          const column =
            family === 'aggregate'
              ? subscriptions.serviceName
              : subscriptions.aggregateName;
          const [name, aggregateId] = key.split('/');
          const route = db
            .select()
            .from(subscriptions)
            .where(eq(column, name!))
            .all()
            .find(
              row => row.aggregateId === (aggregateId ?? source.aggregateId),
            );
          expect(route?.subscriberId).toBeDefined();
          const baseline = db
            .select()
            .from(pendingBaselines)
            .where(eq(pendingBaselines.subscriberId, route!.subscriberId))
            .get();
          const delta = db
            .select()
            .from(pendingChanges)
            .where(eq(pendingChanges.selectionId, route!.selectionId))
            .get();
          const { resources } =
            yield* selectionDbConfig.tables.pendingBaselines.decodeRow(
              baseline!,
            );
          const { changes } =
            yield* selectionDbConfig.tables.pendingChanges.decodeRow(delta!);
          expect(resources.map(row => row.id)).toEqual([rowId]);
          expect(changes.upserted.map(row => row.id)).toEqual([rowId]);
          expect(changes.deleted).toEqual([]);
        }
      });
      const insertedAt = { createdAt: new Date(1), updatedAt: new Date(1) };

      if (family === 'aggregate') {
        const publisher = server.makeActor({
          definition: server.defineAggregateActor({ name: 'publisher' }),
          version: 1,
          db: modelDb,
          subscribable: true,
          exposedModels: { profile },
          selections: {
            profile: modelDb.findMany(profile, {
              where: { organizationId: { eq: sql.placeholder('serviceName') } },
            }),
          },
        });
        const release = server.makeAggregate({
          definition: aggregate,
          version: 1,
          models: { profile },
          actors: { publisher },
        });
        const subscription = {
          publisher: { aggregate, version: 1, actor: publisher },
        } as const;
        const directory = server.makeService({
          definition: service,
          version: 1,
          models: {},
          actors: {},
          subscriptions: subscription,
        });
        const reports = server.makeService({
          definition: sdk.defineService({ name: 'reports' }),
          version: 1,
          models: {},
          actors: {},
          subscriptions: subscription,
        });
        const system = server.makeSystem({
          name: 'publisher-identity',
          aggregates: {
            organization: { releases: { 1: release } },
          },
          services: {
            directory: { releases: { 1: directory } },
            reports: {
              releases: { 1: reports },
            },
          },
        });
        const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
          server.makeSystemSpec({ system }),
        );
        const rows = [
          {
            ...insertedAt,
            id: 'pro_directory',
            organizationId: 'directory',
            username: 'dir',
          },
          {
            ...insertedAt,
            id: 'pro_reports',
            organizationId: 'reports',
            username: 'report',
          },
        ];
        db.insert(profile.drizzleSchema).values(rows).run();
        const key = {
          systemId: source.systemId,
          aggregateName: source.aggregateName,
          aggregateVersion: source.aggregateVersion,
          aggregateId: source.aggregateId,
        };
        for (const binding of getAggregateSelectionSubscriptions(spec, key)) {
          yield* subscribeAggregateSelection({
            ...query,
            key,
            getSystemSpec: () => Effect.succeed(spec),
            getRelease: () => release,
            subscription: {
              binding,
              subscriber: {
                systemId: source.systemId,
                serviceName: binding.serviceName,
                serviceVersion: 1,
              },
            },
          });
        }
        yield* check(
          [
            { key: 'directory', rowId: 'pro_directory' },
            { key: 'reports', rowId: 'pro_reports' },
          ],
          release,
        );
      } else {
        const publisher = server.makeActor({
          definition: server.defineServiceActor({ name: 'publisher' }),
          version: 1,
          db: modelDb,
          subscribable: true,
          exposedModels: { profile },
          selections: {
            profile: modelDb.findMany(profile, {
              where: {
                organizationId: { eq: sql.placeholder('aggregateName') },
                username: { eq: sql.placeholder('aggregateId') },
              },
            }),
          },
        });
        const release = server.makeService({
          definition: service,
          version: 1,
          models: { profile },
          actors: { publisher },
        });
        const subscription = {
          publisher: { service, version: 1, actor: publisher },
        } as const;
        const organization = server.makeAggregate({
          definition: aggregate,
          version: 1,
          models: {},
          actors: {},
          subscriptions: subscription,
        });
        const association = server.makeAggregate({
          definition: sdk.defineAggregate({ name: 'association' }),
          version: 1,
          models: {},
          actors: {},
          subscriptions: subscription,
        });
        const system = server.makeSystem({
          name: 'publisher-identity',
          aggregates: {
            organization: {
              releases: { 1: organization },
            },
            association: {
              releases: { 1: association },
            },
          },
          services: {
            directory: { releases: { 1: release } },
          },
        });
        const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
          server.makeSystemSpec({ system }),
        );
        const rows = [
          {
            ...insertedAt,
            id: 'pro_org_acme',
            organizationId: 'organization',
            username: 'acme',
          },
          {
            ...insertedAt,
            id: 'pro_org_beacon',
            organizationId: 'organization',
            username: 'beacon',
          },
          {
            ...insertedAt,
            id: 'pro_assoc_acme',
            organizationId: 'association',
            username: 'acme',
          },
        ];
        db.insert(profile.drizzleSchema).values(rows).run();
        const key = {
          systemId: source.systemId,
          serviceName: source.serviceName,
          serviceVersion: 1,
        };
        for (const [aggregateName, aggregateId] of [
          ['organization', 'acme'],
          ['organization', 'beacon'],
          ['association', 'acme'],
        ] as const) {
          const subscriber = {
            systemId: source.systemId,
            aggregateName,
            aggregateId,
            aggregateVersion: 1,
          };
          const [binding] = getServiceSelectionSubscriptions(spec, subscriber);
          if (!binding) throw new Error('Missing verified subscription');
          yield* subscribeServiceSelection({
            ...query,
            key,
            getSystemSpec: () => Effect.succeed(spec),
            getRelease: () => release,
            subscription: { binding, subscriber },
          });
        }
        yield* check(
          [
            { key: 'organization/acme', rowId: 'pro_org_acme' },
            { key: 'organization/beacon', rowId: 'pro_org_beacon' },
            { key: 'association/acme', rowId: 'pro_assoc_acme' },
          ],
          release,
        );
      }
    }),
  );
});
