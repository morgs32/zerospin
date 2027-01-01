import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { runInDurableObject } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { afterEach, expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Reselect the actual Team catalog after initializing its directory fixture.
import { system as chatroom } from '../../src/zerospin/system.ts';
import { deferAlarm } from '../selection/deferAlarm.ts';

import { system as directory } from './system.ts';

afterEach(() => vi.restoreAllMocks());

/**
 * 1. Initialize both subscriber releases before any Team can enroll.
 * 2. Omit Search and verify that its exact ready release remains executable.
 * 3. Register a new Team and inspect each durable enrollment before delivery.
 */
it('enrolls a new Team once for each executable Service even when the catalog omits Search', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const aggregate = { aggregateName: 'team', aggregateId: 'new-team' };
  const search = { serviceName: 'search', serviceVersion: 1 };
  const users = { serviceName: 'users', serviceVersion: 1 };
  const consumers = [search, users];
  const binding = {
    systemId: getInstanceSystemId(),
    ...aggregate,
    aggregateVersion: 2,
    actorName: 'invitationPublisher',
    actorVersion: 1,
    namespace: 'invitationPublisher',
  };
  const directorySpec = makeSystemSpec({ system: directory });
  const chatroomSpec = makeSystemSpec({ system: chatroom });
  await runInDurableObject(catalog, async (repo, { storage }) => {
    // 1 — Registering declarations alone cannot grant the pending subscribers.
    deferAlarm(storage);
    expect(
      (await repo.registerSystemSpec({ spec: directorySpec })).result._tag,
    ).toBe('Success');
    for (const consumer of consumers) {
      expect(
        (await repo.getExecutableOwnerSpec(consumer)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-not-ready' },
      });
    }
    expect((await repo.initialize()).result).toEqual({
      _tag: 'Success',
      success: [],
    });
    for (const consumer of consumers) {
      expect(
        (await repo.getExecutableOwnerSpec(consumer)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { hash: directorySpec.hash },
      });
    }

    // 2 — Search is omitted by the current catalog, but keeps the grant it earned.
    expect(
      (await repo.registerSystemSpec({ spec: chatroomSpec })).result._tag,
    ).toBe('Success');
    expect((await repo.getAcceptedSystemSpec()).result).toMatchObject({
      _tag: 'Success',
      success: { hash: chatroomSpec.hash },
    });
    expect((await repo.getExecutableOwnerSpec(search)).result).toMatchObject({
      _tag: 'Success',
      success: { hash: directorySpec.hash },
    });

    expect((await repo.getExecutableOwnerSpec(users)).result).toMatchObject({
      _tag: 'Success',
      success: { hash: chatroomSpec.hash },
    });

    // 3 — Retry membership while the alarm is held and require one obligation per subscriber.
    expect((await repo.hasAggregate(aggregate)).result).toEqual({
      _tag: 'Success',
      success: false,
    });
    for (let registration = 0; registration < 2; registration++) {
      expect((await repo.registerAggregate(aggregate)).result._tag).toBe(
        'Success',
      );
    }
    const pending = storage.kv.list({
      prefix: 'pending-selection-enrollment/',
    });
    expect(Array.from(pending, ([, value]) => value)).toEqual(
      consumers.map(consumer => ({ ...binding, ...consumer })),
    );
  });
});
