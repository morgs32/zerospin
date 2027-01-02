import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise actual Instance and release Worker boundaries. */
import { getNativeSystemApi } from '../../../../packages/system-worker/src/getNativeSystemApi/getNativeSystemApi.ts';
import { getServiceChain } from '../../../../packages/system-worker/src/ServiceChain/getServiceChain.ts';
import { getServiceVersionRepo } from '../../../../packages/system-worker/src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { getInstanceSystemId } from '../../../../packages/system-worker/src/workerConfiguration/getInstanceSystemId.ts';
import { activateReleaseRetirements } from '../../../../packages/system-worker/tests/activateReleaseRetirements.ts';
import { deferAlarm } from '../selection/deferAlarm.ts';
/* oxlint-enable eslint/no-restricted-imports */

afterEach(() => vi.restoreAllMocks());

// 1. Admit and execute the refresh with alarm delivery deferred.
// 2. Fence application admission while the original continuation is pending.
// 3. Dispatch the Chain alarm and observe the finished continuation and retirement.
// 4. Verify the exact authored command and continuation in retained history.
it('finishes an admitted invitation refresh after Users closes application admission', async () => {
  // 1 — Admit and execute the refresh with alarm delivery deferred.
  const api = getNativeSystemApi(getInstanceSystemId());
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());

  const release = { serviceName: 'users', serviceVersion: 1 };
  const systemId = getInstanceSystemId();
  const catalog = exports.SystemRepo.getByName('system');
  const chain = Effect.runSync(
    getServiceChain({ key: { systemId, ...release } }),
  );
  await runInDurableObject(catalog, (_, { storage }) => {
    deferAlarm(storage);
  });
  await runInDurableObject(chain, (_, { storage }) => {
    deferAlarm(storage);
  });
  const command = {
    ...release,
    origin: 'direct',
    actorName: 'account',
    actorVersion: 1,
    commandName: 'refreshInvitations',
    contractVersion: 1,
    payload: '{"userId":"user_alice"}',
    claims: { identity: { userId: 'user_alice' } },
  } as const;
  const admitted = (await chain.admitDirectCommand({ command })).result;
  if (admitted._tag !== 'Success') expect.fail(admitted.failure.code);
  const { serviceIndex } = admitted.success;
  expect((await chain.executeCommandsThrough(serviceIndex)).result._tag).toBe(
    'Success',
  );

  // 2 — Fence application admission while the original continuation is pending.
  expect(await activateReleaseRetirements([release])).toMatchObject({
    _tag: 'Success',
  });
  expect((await catalog.retireReleases([release])).result).toEqual({
    _tag: 'Success',
    success: { status: 'retiring', releases: [release] },
  });
  expect((await catalog.reconcileReleaseUse(release)).result).toMatchObject({
    _tag: 'Success',
    success: [
      expect.objectContaining({
        repoType: 'ServiceChain',
        status: 'active',
        work: expect.arrayContaining([
          expect.objectContaining({ serviceIndex }),
        ]),
      }),
    ],
  });
  expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });

  // 3 — Dispatch the Chain alarm and observe the finished continuation and retirement.
  // The fixture has no Clerk provider credential. The real continuation
  // must still consume that failure and transition the pending check.
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  const owner = await Effect.runPromise(
    getServiceVersionRepo({ key: { systemId, ...release } }),
  );
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(chain);
        return (await owner.getRepoTableRows({ tableName: 'emailCheck' }))
          .result;
      },
      { timeout: 8_000 },
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        rows: [
          expect.objectContaining({
            userId: 'user_alice',
            status: 'failed',
          }),
        ],
      },
    });
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(catalog);
        return (await catalog.retireReleases([release])).result;
      },
      {
        timeout: 8_000,
      },
    )
    .toEqual({
      _tag: 'Success',
      success: { status: 'retired', releases: [release] },
    });
  expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });

  // 4 — Verify the exact authored command and continuation in retained history.
  const commands = [];
  let afterIndex = serviceIndex - 1;
  while (true) {
    const history = (await chain.readReplayPage({ afterIndex })).result;
    if (history._tag !== 'Success') expect.fail(history.failure.code);
    const { rows, lastIndex } = history.success;
    commands.push(...rows.filter(command => command.origin !== 'subscription'));
    const last = rows.at(-1);
    if (!last || last.serviceIndex === lastIndex) break;
    afterIndex = last.serviceIndex;
  }
  expect(commands).toMatchObject([
    {
      id: admitted.success.id,
      commandName: 'refreshInvitations',
      serviceIndex,
      origin: 'direct',
    },
    {
      commandName: 'applyVerifiedEmails',
      sourceIndex: serviceIndex,
      origin: 'continuation',
    },
  ]);
  const continuation = commands[1];
  if (!continuation) expect.fail('Missing continuation command');
  expect(
    (
      await owner.readEvaluatedCommand({
        serviceIndex: continuation.serviceIndex,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      id: continuation.id,
      commandName: 'applyVerifiedEmails',
      sourceIndex: serviceIndex,
      origin: 'continuation',
      outcome: { _tag: 'Success' },
    },
  });
}, 20_000);
