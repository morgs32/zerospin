import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Drive AggregateChain and AggregateVersionRepo with the same admitted command. */
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { readAdmittedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { AggregateVersionChains } from '../../../packages/system-worker/src/repoServices/AggregateVersionChains.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { organization } from './selection/organizationV1.ts';
import { rebuiltOrganizationV2 } from './selection/rebuiltOrganizationV2.ts';
import { profileSystem } from './selectionFixtures.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: profileSystem.name,
  services: profileSystem.services,
  aggregates: {
    organization: { releases: { 1: organization, 2: rebuiltOrganizationV2 } },
  },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

describe('Organization profile history', () => {
  it.effect(
    'rebuilds from the empty initial input at zero and keeps the original Service row ID',
    () =>
      Effect.gen(function* () {
        const chain = yield* openHarnessDb(aggregateChainDbConfig);
        const { commandProgress, commands } = aggregateChainDbConfig.schema;
        const key = {
          systemId: system.name,
          aggregateName: 'organization',
          aggregateId: 'acme',
        };
        const registered = makeSystemSpec({ system });
        const address = { ...key, aggregateVersion: 1 };
        const source = {
          systemId: key.systemId,
          serviceName: 'users',
          serviceVersion: 1,
        };
        const [binding] = getServiceSelectionSubscriptions(registered, address);
        assert.isDefined(binding);
        chain
          .insert(commandProgress)
          .values({
            singleton: 1,
            aggregateName: key.aggregateName,
            admittedThroughIndex: 0,
            lastUuidV7: null,
            finalizedThroughIndex: 0,
            compactedThroughIndex: 0,
          })
          .run();
        const admission = {
          db: chain,
          key,
          registered,
          commitWithRecovery: identity,
        };
        yield* admitServiceSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              sourceIndex: 0,
              changes: { upserted: [], deleted: [] },
            },
          },
        });
        yield* admitServiceSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Delta',
              sourceIndex: 4,
              previousSourceIndex: 0,
              changes: {
                upserted: [
                  {
                    modelName: 'profile',
                    version: 1,
                    id: 'pro_alice',
                    username: 'alice',
                    createdAt: new Date(0),
                    updatedAt: new Date(0),
                  },
                ],
                deleted: [],
              },
            },
          },
        });
        const models: IAnyModels = organization.models;
        const open = openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: aggregateVersionRepoDbConfig.tables,
          }),
        );
        const original = yield* open;
        const replay = yield* open;
        const history = chain
          .select()
          .from(commands)
          .orderBy(commands.aggregateIndex)
          .all();
        expect(history).toHaveLength(2);
        for (const command of history) {
          const row = readAdmittedAggregateCommand(command, key);
          const executed = yield* materializeCommandTx(original, {
            key: address,
            aggregateRelease: organization,
            mode: 'original',
            commitWithRecovery: identity,
            row,
          });
          assert.isDefined(executed);
          expect(executed.outcome._tag).toBe('Success');
          const evaluated = yield* materializeCommandTx(replay, {
            key: { ...key, aggregateVersion: 2 },
            aggregateRelease: rebuiltOrganizationV2,
            mode: 'replay',
            commitWithRecovery: identity,
            row: executed,
            retainedCommand: null,
          });
          expect(evaluated?.outcome._tag).toBe('Success');
          for (const db of [original, replay]) {
            expect(
              db
                .select()
                .from(organization.subscriptions.members.profile.drizzleSchema)
                .all(),
            ).toMatchObject(
              row.aggregateIndex === 1
                ? []
                : [{ id: 'pro_alice', username: 'alice' }],
            );
          }
        }
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
