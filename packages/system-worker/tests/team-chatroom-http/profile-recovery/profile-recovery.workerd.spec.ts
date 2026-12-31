import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { AggregateChain } from '@zerospin/system-worker/AggregateChain/AggregateChain';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

import {
  deferAlarms,
  deferredAlarm,
  evictArmedSource,
  initializeSelectionSystem,
  recordedReply,
  rows,
} from '../selectionRecovery.ts';

import { system } from './system.ts';

afterEach(() => vi.restoreAllMocks());

/*
 * 1. Initialize Beacon at zero and enroll Acme.
 * 2. Commit separate profiles at 41 and 42 before either delivery.
 * 3. Lose Acme’s delta reply at 42 while Beacon acknowledges 41.
 * 4. Change only Acme at 43 and lose the batch reply after recovering 42.
 * 5. Retry both deltas and verify both Organizations’ independent progress.
 */
it('recovers each Organization’s own profiles without advancing the other subscription', async () => {
  const spec = await initializeSelectionSystem(system);
  const systemId = getInstanceSystemId();
  const users = { serviceName: 'users', serviceVersion: 1 };
  const key = { systemId, ...users };
  const source = Effect.runSync(ServiceVersionRepo.getRepo({ key }));
  const subscriptions = () => rows(source, 'subscriptions');
  const usersChain = Effect.runSync(getServiceChain({ key }));
  const organization = async (aggregateId: string) => {
    const subscriber = {
      systemId,
      aggregateName: 'organization',
      aggregateVersion: 1,
      aggregateId,
    };
    const binding = getServiceSelectionSubscriptions(spec, subscriber)[0]!;
    const chain = Effect.runSync(AggregateChain.getRepo({ key: subscriber }));
    const repo = await Effect.runPromise(
      getAggregateVersionRepo({ key: subscriber }),
    );
    return {
      subscription: { subscriber, binding },
      binding,
      assignments: () => rows(chain, 'selectionAssignments'),
      profiles: () => rows(repo, 'profile'),
      async command(aggregateIndex: number) {
        const { result } = await chain.getAggregateCommand({ aggregateIndex });
        if (result._tag === 'Failure') {
          expect.fail(JSON.stringify(result.failure));
        }
        const command = result.success;
        if (command) {
          expect(command).not.toHaveProperty('outcome');
          expect(command).not.toHaveProperty('aggregateVersion');
        }
        return command;
      },
    };
  };
  const beacon = await organization('beacon');
  const acme = await organization('acme');

  // 1 — Leave Acme awaiting its first admission.
  const armed = { before: deferredAlarm, after: deferredAlarm };
  await deferAlarms(source);
  expect(
    (await source.subscribeSelection(beacon.subscription)).result._tag,
  ).toBe('Success');
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(subscriptions)
    .toMatchObject([{ ...beacon.binding, acknowledgedIndex: 0 }]);
  expect((await source.subscribeSelection(acme.subscription)).result._tag).toBe(
    'Success',
  );

  // 2 — Earlier writes belong to neither Organization and must leave both tips at zero.
  const save = {
    ...users,
    origin: 'direct',
    commandName: 'saveProfile',
    contractVersion: 1,
  } as const;
  for (let serviceIndex = 1; serviceIndex <= 40; serviceIndex++) {
    const admission = await usersChain.admitDirectCommand({
      command: {
        ...save,
        payload: JSON.stringify({
          userId: 'other',
          organizationId: 'other',
          username: 'Private',
        }),
      },
    });
    expect(admission.result).toMatchObject({
      _tag: 'Success',
      success: { serviceIndex },
    });
  }
  const succeeded = { _tag: 'Success' };
  for (const profile of [
    { userId: 'blair', organizationId: 'beacon', username: 'Blair' },
    { userId: 'alice', organizationId: 'acme', username: 'Alice' },
  ]) {
    const written = await usersChain.executeDirectCommand({
      command: { ...save, payload: JSON.stringify(profile) },
    });
    expect(written.result).toMatchObject({
      _tag: 'Success',
      success: succeeded,
    });
  }
  expect(await rows(source, 'selections')).toMatchObject([
    { aggregateId: 'beacon', tip: 41 },
    { aggregateId: 'acme', tip: 42 },
  ]);
  expect(await rows(source, 'pendingChanges')).toMatchObject([
    { sourceIndex: 41, previousSourceIndex: 0 },
    { sourceIndex: 42, previousSourceIndex: 0 },
  ]);
  expect(await acme.assignments()).toEqual([]);

  // 3 — Acme acknowledges its frozen baseline at zero, then loses the delta reply.
  const earlierDelta = 'users/acme/Delta/42';
  await env.BUCKET.put(earlierDelta + '/lose', '');
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  const beaconAck = { ...beacon.binding, acknowledgedIndex: 41 };
  await expect
    .poll(subscriptions)
    .toMatchObject([beaconAck, { ...acme.binding, acknowledgedIndex: 0 }]);
  await expect.poll(acme.assignments).toMatchObject([
    { ...acme.binding, sourceIndex: 0, destinationIndex: 1 },
    { ...acme.binding, sourceIndex: 42, destinationIndex: 2 },
  ]);
  expect(await rows(source, 'pendingChanges')).toMatchObject([
    { sourceIndex: 42, previousSourceIndex: 0 },
  ]);
  const alice = { id: 'pro_alice', username: 'Alice' };
  const blair = { id: 'pro_blair', username: 'Blair' };
  await expect.poll(acme.profiles).toMatchObject([alice]);
  await expect.poll(beacon.profiles).toMatchObject([blair]);
  await expect.poll(() => env.BUCKET.head(earlierDelta + '/lose')).toBeNull();
  const beaconAssignments = await beacon.assignments();
  const acmeAssignments = await acme.assignments();
  expect(beaconAssignments).toMatchObject([
    { ...beacon.binding, sourceIndex: 0, destinationIndex: 1 },
    { ...beacon.binding, sourceIndex: 41, destinationIndex: 2 },
  ]);
  await expect
    .poll(() => beacon.command(1))
    .toMatchObject({
      id: beaconAssignments[0]!.id,
      aggregateIndex: 1,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: beacon.binding.serviceName,
      publisherVersion: beacon.binding.serviceVersion,
      commandName: 'startSubscription',
      sourceIndex: 0,
      payload: { subscription: beacon.binding.namespace, rows: [] },
    });
  await expect
    .poll(() => beacon.command(2))
    .toMatchObject({
      id: beaconAssignments[1]!.id,
      aggregateIndex: 2,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: beacon.binding.serviceName,
      publisherVersion: beacon.binding.serviceVersion,
      commandName: 'applySubscriptionDelta',
      sourceIndex: 41,
      payload: {
        subscription: beacon.binding.namespace,
        previousSourceIndex: 0,
        upserted: [blair],
        deleted: [],
      },
    });
  await expect
    .poll(() => acme.command(1))
    .toMatchObject({
      id: acmeAssignments[0]!.id,
      aggregateIndex: 1,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: acme.binding.serviceName,
      publisherVersion: acme.binding.serviceVersion,
      commandName: 'startSubscription',
      sourceIndex: 0,
      payload: { subscription: acme.binding.namespace, rows: [] },
    });
  await expect
    .poll(() => acme.command(2))
    .toMatchObject({
      id: acmeAssignments[1]!.id,
      aggregateIndex: 2,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: acme.binding.serviceName,
      publisherVersion: acme.binding.serviceVersion,
      commandName: 'applySubscriptionDelta',
      sourceIndex: 42,
      payload: {
        subscription: acme.binding.namespace,
        previousSourceIndex: 0,
        upserted: [alice],
        deleted: [],
      },
    });
  const first = await acme.command(1);
  const second = await acme.command(2);

  // 4 — Acme retries 42 and admits 43 in the same batch. The batch reply is lost.
  const amber = { ...alice, username: 'Amber' };
  const changed = await usersChain.executeDirectCommand({
    command: {
      ...save,
      payload: JSON.stringify({
        userId: 'alice',
        organizationId: 'acme',
        username: amber.username,
      }),
    },
  });
  expect(changed.result).toMatchObject({ _tag: 'Success', success: succeeded });
  expect(await rows(source, 'selections')).toMatchObject([
    { aggregateId: 'beacon', tip: 41 },
    { aggregateId: 'acme', tip: 43 },
  ]);
  const changes = await rows(source, 'pendingChanges');
  expect(changes).toMatchObject([
    { sourceIndex: 42, previousSourceIndex: 0 },
    { sourceIndex: 43, previousSourceIndex: 42 },
  ]);
  expect(await acme.profiles()).toMatchObject([alice]);
  expect(await beacon.profiles()).toMatchObject([blair]);

  const delta = 'users/acme/Delta/43';
  await env.BUCKET.put(delta + '/lose', '');
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect.poll(() => env.BUCKET.head(delta + '/lose')).toBeNull();
  expect(await recordedReply(earlierDelta + '/replied')).toEqual(
    await recordedReply(earlierDelta + '/admitted'),
  );
  expect(await subscriptions()).toMatchObject([
    beaconAck,
    { ...acme.binding, acknowledgedIndex: 0 },
  ]);
  expect(await rows(source, 'pendingChanges')).toEqual(changes);
  const assignments = await acme.assignments();
  expect(assignments).toMatchObject([
    ...acmeAssignments,
    { ...acme.binding, sourceIndex: 43, destinationIndex: 3 },
  ]);
  await expect
    .poll(() => acme.command(3))
    .toMatchObject({
      id: assignments[2]!.id,
      aggregateIndex: 3,
      origin: 'subscription',
      contractVersion: 1,
      admittedAt: expect.any(Date),
      publisherName: acme.binding.serviceName,
      publisherVersion: acme.binding.serviceVersion,
      commandName: 'applySubscriptionDelta',
      sourceIndex: 43,
      payload: {
        subscription: acme.binding.namespace,
        previousSourceIndex: 42,
        upserted: [amber],
        deleted: [],
      },
    });
  expect(await acme.profiles()).toMatchObject([amber]);
  expect(await beacon.profiles()).toMatchObject([blair]);
  const third = await acme.command(3);

  // 5 — Recover the batch without sending another input to Beacon.
  expect(await evictArmedSource(source)).toEqual(armed);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  await expect
    .poll(subscriptions)
    .toMatchObject([beaconAck, { ...acme.binding, acknowledgedIndex: 43 }]);
  expect(await rows(source, 'pendingChanges')).toEqual([]);
  expect(await recordedReply(delta + '/replied')).toEqual(
    await recordedReply(delta + '/admitted'),
  );
  expect(await beacon.assignments()).toEqual(beaconAssignments);
  expect(await acme.assignments()).toEqual(assignments);
  expect(await acme.command(1)).toEqual(first);
  expect(await acme.command(2)).toEqual(second);
  expect(await acme.command(3)).toEqual(third);
  expect(await acme.command(4)).toBeNull();
  expect(await beacon.command(3)).toBeNull();
  expect(await acme.profiles()).toMatchObject([amber]);
  expect(await beacon.profiles()).toMatchObject([blair]);
}, 30_000);
