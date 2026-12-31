import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystemSpec } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';

/* oxlint-disable eslint/no-restricted-imports -- Test the enrollment transaction with Team's declaration and Repo alarm. */
import { makeRepoAlarms } from '../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts';
import {
  resolveAggregateSubscription,
  subscribeAggregateSelection,
  subscribeServiceSelection,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionEnrollment.ts';
import { selectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';

import { profileService } from './selection/profileServiceV1.ts';
import { profileSpec } from './selectionFixtures.ts';
/* oxlint-enable eslint/no-restricted-imports */

describe('VersionRepo selection enrollment', () => {
  it.effect(
    'validates the addressed Team and arms recovery before enrollment',
    () =>
      Effect.gen(function* () {
        const spec = makeSystemSpec({ system });
        const key = {
          systemId: 'sys_chatroom',
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'acme',
        };
        expect(
          getAggregateSelectionSubscriptions(spec, {
            ...key,
            aggregateVersion: 1,
          }),
        ).toEqual([]);
        const [binding] = getAggregateSelectionSubscriptions(spec, key);
        if (!binding) throw new Error('Missing Users subscription');
        const models: IAnyModels = teamV2.models;
        const db = yield* openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: selectionDbConfig.tables,
          }),
        );
        const { subscriptions, pendingBaselines } = selectionDbConfig.schema;
        let attempts = 0;
        const failure = new Error('alarm failed');
        const { commitWithRecovery } = makeRepoAlarms(
          {
            getAlarm: async () => null,
            setAlarm: async () => {
              if (++attempts === 1) throw failure;
            },
            deleteAlarm: async () => {},
          },
          () => {},
        );
        const props = {
          db,
          key,
          commitWithRecovery,
          getRelease: () => teamV2,
          readSourceIndex: () => 0,
          subscription: {
            subscriber: {
              systemId: key.systemId,
              serviceName: 'users',
              serviceVersion: 1,
            },
            binding,
          },
          activate: async () => {},
          getSystemSpec: () => Effect.succeed(spec),
        };
        const forged = yield* Effect.exit(
          subscribeAggregateSelection({
            ...props,
            subscription: {
              ...props.subscription,
              binding: { ...binding, aggregateId: 'beacon' },
            },
          }),
        );
        expect(Exit.findErrorOption(forged)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        const historical = { ...props.subscription, through: 1 };
        const refused = yield* Effect.exit(
          resolveAggregateSubscription({ ...props, subscription: historical }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'selection-binding-invalid' },
        });
        expect(attempts).toBe(0);
        const failed = yield* Effect.exit(subscribeAggregateSelection(props));
        expect(Exit.findDefect(failed)).toMatchObject({ success: failure });
        expect(attempts).toBe(1);
        expect(db.select().from(subscriptions).all()).toEqual([]);
        expect(db.select().from(pendingBaselines).all()).toEqual([]);
        yield* subscribeAggregateSelection(props);
        yield* subscribeAggregateSelection(props);
        const baselines = db.select().from(pendingBaselines).all();
        expect(baselines).toHaveLength(1);
        expect(
          yield* selectionDbConfig.tables.pendingBaselines.decodeRow(
            baselines[0]!,
          ),
        ).toMatchObject({ resources: [] });
        expect(db.select().from(subscriptions).all()).toMatchObject([
          { enrolledAt: 0, acknowledgedIndex: null },
        ]);
      }),
  );

  it.effect(
    'refuses a copied profile subscription before exposing or tracking another Organization',
    () =>
      Effect.gen(function* () {
        const key = {
          systemId: 'chatroom',
          serviceName: 'users',
          serviceVersion: 1,
        };
        const subscriber = {
          systemId: key.systemId,
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
        };
        const [binding] = getServiceSelectionSubscriptions(
          profileSpec,
          subscriber,
        );
        if (!binding) throw new Error('Missing Organization subscription');
        const db = yield* openHarnessDb(
          makeResourceDbConfig({
            models: profileService.models,
            otherTables: selectionDbConfig.tables,
          }),
        );
        const { subscriptions } = selectionDbConfig.schema;
        const props = {
          db,
          key,
          subscription: { subscriber, binding },
          commitWithRecovery: identity,
          activate: async () => {},
          getSystemSpec: () => Effect.succeed(profileSpec),
          getRelease: () => profileService,
          readSourceIndex: () => 0,
        };
        const forged = yield* Effect.exit(
          subscribeServiceSelection({
            ...props,
            subscription: {
              ...props.subscription,
              binding: { ...binding, aggregateId: 'beacon' },
            },
          }),
        );
        expect(Exit.findErrorOption(forged)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        expect(db.select().from(subscriptions).all()).toEqual([]);
        yield* subscribeServiceSelection(props);
        expect(db.select().from(subscriptions).all()).toHaveLength(1);
      }),
  );
});
