import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { createServerClient } from '@zerospin/sdk/server';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use Team Chatroom's configured file layout.
import { attachments } from '../../../../examples/team-chatroom/src/zerospin/modules/attachments.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { InstanceRouter } from '../../src/InstanceRouter.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { teamV1, userV1 } from './system.ts';

it('finishes a committed message copy after the sender leaves the Team', async () => {
  if (!env.ZEROSPIN_SECRET_KEY) {
    throw new Error('Fixture Instance secret is missing');
  }
  const teamId = 'departure',
    userId = 'leaving-member',
    assetId = 'before-departure';
  const api = getNativeSystemApi(getInstanceSystemId());
  const team = createServerClient({
    url: 'https://api.team-chatroom.zerospin.localhost',
    secretKey: env.ZEROSPIN_SECRET_KEY,
  }).getAggregateApi(teamV1, teamId);
  const joined = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV1, {
      aggregateId: teamId,
      contractName: 'addTeamMember',
      payload: { userId },
    }),
  );
  expect(joined.result._tag).toBe('Success');
  await Effect.runPromise(
    attachments
      .storeOriginal(
        { userId, assetId },
        new File(['Original'], assetId, { type: 'text/plain' }),
      )
      .pipe(Effect.provide(mediaLibraryStorage(env))),
  );
  const registered = await Effect.runPromise(
    api.executeSystemAggregateCommand(userV1, {
      aggregateId: userId,
      contractName: 'registerAsset',
      payload: { assetId },
    }),
  );
  expect(registered.result._tag).toBe('Success');

  const release = Promise.withResolvers<void>();
  const issue = InstanceRouter.prototype.readAggregateApi;
  const ownership = vi
    .spyOn(InstanceRouter.prototype, 'readAggregateApi')
    .mockImplementation(
      async function (this: InstanceRouter, address, method, input) {
        if (
          address.aggregateName === 'user' &&
          address.aggregateId === userId
        ) {
          await release.promise;
        }
        return issue.call(this, address, method, input);
      },
    );
  const messageId = 'msg_departure';
  const sent = Effect.runPromise(
    api.executeSystemAggregateCommand(teamV1, {
      aggregateId: teamId,
      contractName: 'sendMessage',
      payload: {
        messageId,
        senderUserId: userId,
        body: 'Before leaving',
        attachments: [{ assetId }],
      },
    }),
  );
  try {
    await expect
      .poll(() => ownership.mock.calls.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    const pending = await team.welcomeAttachments({ messageId });
    expect(pending.result).toMatchObject({
      _tag: 'Success',
      success: [{ assetId, status: 'pending' }],
    });
    const removed = await Effect.runPromise(
      api.executeSystemAggregateCommand(teamV1, {
        aggregateId: teamId,
        contractName: 'removeTeamMember',
        payload: { userId },
      }),
    );
    expect(removed.result._tag).toBe('Success');
  } finally {
    release.resolve();
  }
  expect((await sent).result._tag).toBe('Success');
  const ready = await team.welcomeAttachments({ messageId });
  expect(ready.result).toMatchObject({
    _tag: 'Success',
    success: [{ assetId, status: 'ready' }],
  });
  expect(
    (
      await team.findMemberAttachment({
        userId,
        assetId: 'mat_msg_departure-0',
      })
    ).result,
  ).toMatchObject({ _tag: 'Failure', failure: 'team-member-not-found' });
});
