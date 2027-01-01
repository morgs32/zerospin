import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import * as Effect from 'effect/Effect';
import { assert, expect, it } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Inspect the publisher's durable readiness record. */
import { readSelectionReadinessBound } from '../../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { subscribeServiceSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/initializeSelections.ts';
import { verifyServiceSelection } from '../../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import {
  initializeSelectionSystem,
  rows,
} from '../../../../packages/system-worker/tests/team-chatroom-http/selectionInspection.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { system } from './system.ts';

it('recovers a fixed sparse Users bound after publisher eviction and newer selected work', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const aggregate = {
    systemId,
    aggregateName: 'organization',
    aggregateVersion: 1,
    aggregateId: 'acme',
  };
  const service = { systemId, serviceName: 'users', serviceVersion: 1 };
  const [binding] = getServiceSelectionSubscriptions(spec, aggregate);
  assert(binding);
  const serviceChain = Effect.runSync(getServiceChain({ key: service }));
  const aggregateChain = Effect.runSync(
    AggregateChain.getRepo({ key: aggregate }),
  );
  const publisher = await Effect.runPromise(
    getServiceVersionRepo({ key: service }),
  );
  const local = Effect.runSync(ServiceVersionRepo.getRepo({ key: service }));
  const zero = await Effect.runPromise(
    subscribeServiceSelection({
      binding,
      authorize: () => Effect.void,
      initializationId: 'zero',
    }),
  );
  expect(await Effect.runPromise(zero.catchup)).toBe(0);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 0 }));

  for (const [index, organizationId] of [
    'beacon',
    'beacon',
    'beacon',
    'beacon',
    'acme',
    'beacon',
    'beacon',
    'beacon',
    'beacon',
  ].entries()) {
    expect(
      (
        await serviceChain.executeDirectCommand({
          command: {
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({
              organizationId,
              suffix: String(index + 1),
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  const initializationId = 'sparse';
  const readBound = () =>
    runInDurableObject(local, (_, { storage }) =>
      readSelectionReadinessBound(binding, {
        kv: storage.kv,
        initializationId,
        publisherVersion: binding.serviceVersion,
      }),
    );
  // Discard the first successful reply. The publisher already holds both positions.
  await Effect.runPromise(
    subscribeServiceSelection({
      binding,
      authorize: () => Effect.void,
      initializationId,
    }),
  );
  expect(await readBound()).toMatchObject({
    materializedThrough: 9,
    selectedThrough: 5,
  });
  const recorded = await rows(aggregateChain, 'selectionAssignments');
  expect(recorded.map(row => row.sourceIndex)).not.toContain(9);
  for (const [index, organizationId] of [
    'beacon',
    'beacon',
    'acme',
  ].entries()) {
    expect(
      (
        await serviceChain.executeDirectCommand({
          command: {
            serviceName: 'users',
            serviceVersion: 1,
            origin: 'direct',
            commandName: 'saveProfiles',
            contractVersion: 1,
            payload: JSON.stringify({
              organizationId,
              suffix: String(index + 10),
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
  }
  await evictDurableObject(local);
  const { catchup } = await Effect.runPromise(
    subscribeServiceSelection({
      binding,
      authorize: () => Effect.void,
      initializationId,
    }),
  );
  expect(await readBound()).toMatchObject({
    materializedThrough: 9,
    selectedThrough: 5,
  });
  expect(await Effect.runPromise(catchup)).toBe(5);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 5 }));
  expect(await Effect.runPromise(zero.catchup)).toBe(0);
  const latest = await Effect.runPromise(
    subscribeServiceSelection({ binding, authorize: () => Effect.void }),
  );
  expect(await Effect.runPromise(latest.catchup)).toBe(12);
  await Effect.runPromise(verifyServiceSelection({ binding, through: 12 }));
  expect(
    (await rows(aggregateChain, 'selectionAssignments')).map(
      row => row.sourceIndex,
    ),
  ).toEqual([0, 5, 12]);
  expect(await rows(publisher, 'subscriptions')).toMatchObject([
    { enrolledAt: 0, acknowledgedIndex: 12 },
  ]);
  expect(await rows(publisher, 'pendingChanges')).toEqual([]);
}, 20_000);
