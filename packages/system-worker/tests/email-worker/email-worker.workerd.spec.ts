import type { IActorGatewayRpc } from '@zerospin/core/systemApi/IActorGatewayRpc';
import { newSyncRpcSession } from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import { makeActorApi } from '@zerospin/sdk/server';
import { runInDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { getTableName } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { beforeAll, expect, it, vi } from 'vitest';

import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { AggregateChain } from '../../src/SystemWorker.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { deliveryV1 } from './deliveryV1.ts';
import type EmailWorker from './EmailWorker.ts';
import { mailboxV1 } from './mailboxV1.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      EMAIL_WORKER: Service<EmailWorker>;
    }
  }
}

const systemId = getInstanceSystemId();
const api = getNativeSystemApi(systemId);
beforeAll(async () => {
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
});

async function readMailboxState(aggregateId: string, nextIndex: number) {
  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: { systemId, aggregateName: 'mailbox', aggregateId },
    }),
  );
  const { result } = await chain.getAggregateCommand({
    aggregateIndex: nextIndex,
  });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  const producers = await runInDurableObject(chain, ({ db, schema }) =>
    db.select().from(schema.nodeProducers).all(),
  );
  const registrations = [];
  for (const repoType of [
    'AggregateActorChain',
    'AggregateActorVersionRepo',
    'AggregateActorCommandArchive',
    'AggregateActorExposedArchive',
  ] as const) {
    registrations.push(
      ...(await Effect.runPromise(api.getRepoRegistrations({ repoType }))),
    );
  }
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: {
        systemId,
        aggregateName: 'mailbox',
        aggregateVersion: 1,
        aggregateId,
      },
    }),
  );
  const deliveries = await repo.getRepoTableRows({
    tableName: getTableName(deliveryV1.drizzleSchema),
  });
  if (deliveries.result._tag === 'Failure') {
    expect.fail(deliveries.result.failure.code);
  }
  return {
    nextCommand: result.success,
    producers,
    registrations: registrations.filter(row =>
      row.repoName.includes(`/${aggregateId}/`),
    ),
    deliveries: deliveries.result.success.rows,
    markers: (await env.BUCKET.list()).objects
      .map(object => object.key)
      .filter(key => key.endsWith('/' + aggregateId)),
  };
}

// 1. Refuse a stale grant. 2. Deliver once and revoke. 3. Inspect retained history.
it('delivers one identity-bound reference from a Worker without an Instance secret', async () => {
  // 1. A refused version must not consume the valid credential for the next call.
  using http = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  using gateway = newSyncRpcSession<IActorGatewayRpc>('https://system.test');
  const stale = await gateway.executeAggregateActorCommand({
    args: [
      {
        aggregateName: 'mailbox',
        aggregateVersion: 1,
        aggregateId: 'permitted',
        kind: 'actor',
        actorName: 'inboundEmail',
        actorVersion: 1,
        commandName: 'receiveEmail',
        contractVersion: 2,
        credentials: { token: 'delivery-token' },
        payload: JSON.stringify({ deliveryId: 'forbidden' }),
      },
    ],
    traceContext: null,
  });
  expect(http).toHaveBeenCalledTimes(1);
  expect(stale.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  expect(await readMailboxState('permitted', 1)).toEqual({
    markers: [],
    deliveries: [],
    nextCommand: null,
    producers: [],
    registrations: [],
  });
  // 2. The second call on the same binding must observe revocation.
  const results = await env.EMAIL_WORKER.deliver(
    'permitted',
    { token: 'delivery-token' },
    [{ deliveryId: 'first' }, { deliveryId: 'second' }],
    async () => {
      await env.BUCKET.put('revoked/permitted', '');
    },
  );
  expect(results).toEqual(['Success', 'aggregate-authentication-failed']);
  await expect
    .poll(() => readMailboxState('permitted', 2))
    .toEqual({
      markers: ['revoked/permitted'],
      deliveries: [
        expect.objectContaining({ id: 'dlv_first', workerId: 'inbound' }),
      ],
      nextCommand: null,
      producers: [],
      registrations: [
        expect.objectContaining({
          repoType: 'AggregateActorChain',
          repoName: `aac_${systemId}/permitted/mailbox/inboundEmail/{"workerId":"inbound"}`,
        }),
      ],
    });
  // 3. Only the first delivery and its verified facts belong in history.
  const history = await Effect.runPromise(
    getAggregateVersionChain({
      key: {
        systemId,
        aggregateName: 'mailbox',
        aggregateVersion: 1,
        aggregateId: 'permitted',
      },
    }),
  );
  const { result } = await history.getEvaluatedCommandPage({ afterIndex: 0 });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  expect(result.success.rows).toMatchObject([
    {
      actorName: 'inboundEmail',
      actorVersion: 1,
      origin: 'direct',
      commandName: 'receiveEmail',
      operations: [{ modelName: 'delivery', resourceId: 'dlv_first' }],
    },
  ]);
  const command = result.success.rows[0]!;
  expect(command).toHaveProperty('claims', {
    identity: { workerId: 'inbound' },
    claims: { mailbox: 'permitted' },
    expiresAt: Date.UTC(2100, 0, 1),
  });
  expect(JSON.parse(command.payload!)).toEqual({
    deliveryId: 'first',
    workerId: 'inbound',
  });
  expect(JSON.stringify(command)).not.toContain('delivery-token');
  for (const field of ['credentials', 'nodeId', 'sessionName', 'pushIndex']) {
    expect(command).not.toHaveProperty(field);
  }
});

it.each([
  ['bad-credentials', 'invalid-token', 'aggregate-authentication-failed'],
  ['unauthorized', 'delivery-token', 'session-access-revoked'],
] as const)(
  'refuses delivery to %s before admission',
  async (aggregateId, token, code) => {
    expect(
      await env.EMAIL_WORKER.deliver(aggregateId, { token }, [
        { deliveryId: 'forbidden' },
      ]),
    ).toEqual([code]);
    expect(await readMailboxState(aggregateId, 1)).toEqual({
      markers: [],
      deliveries: [],
      nextCommand: null,
      producers: [],
      registrations: [],
    });
  },
);

it('rejects protected fields and asserted identity before any HTTP request', async () => {
  using http = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const mailbox = makeActorApi({ url: 'https://system.test' }).getAggregateApi(
    mailboxV1,
    'permitted',
  );
  const credentials = { token: 'delivery-token' };
  const reference = { deliveryId: 'forbidden' };
  const inbound = mailbox.actors.inboundEmail({ credentials });
  // @ts-expect-error The Actor supplies workerId, including when the caller would provide the same value.
  const supplied = inbound.receiveEmail({ ...reference, workerId: 'inbound' });
  expect(await Effect.runPromise(Effect.flip(supplied))).toMatchObject({
    code: 'actor-protected-payload-field',
  });
  // @ts-expect-error Identity is verified by the addressed release.
  const asserted = mailbox.actors.inboundEmail({ credentials, identity: {} });
  expect(
    await Effect.runPromise(Effect.flip(asserted.receiveEmail(reference))),
  ).toMatchObject({ code: 'authentication-credentials-invalid' });
  expect(http).not.toHaveBeenCalled();
});

it.each([
  [
    'identity',
    { identity: { workerId: 'forged' } },
    'aggregate-actor-command-invalid',
  ],
  ['System', { actorName: 'system' }, 'aggregate-actor-command-invalid'],
  ['query', { query: 'messages' }, 'aggregate-actor-command-invalid'],
  [
    'protected field',
    {
      payload: JSON.stringify({ deliveryId: 'forbidden', workerId: 'inbound' }),
    },
    'actor-protected-payload-field',
  ],
  ['stale Actor', { actorVersion: 2 }, 'actor-version-unsupported'],
] as const)(
  'refuses %s at Aggregate ingress',
  async (aggregateId, forged, code) => {
    using http = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) => SELF.fetch(input, init));
    using gateway = newSyncRpcSession<IActorGatewayRpc>('https://system.test');
    const command = {
      aggregateName: 'mailbox',
      aggregateVersion: 1,
      aggregateId,
      kind: 'actor' as const,
      actorName: 'inboundEmail',
      actorVersion: 1,
      commandName: 'receiveEmail',
      contractVersion: 1,
      credentials: { token: 'delivery-token' },
      payload: JSON.stringify({ deliveryId: 'forbidden' }),
      ...forged,
    };
    const { result } = await gateway.executeAggregateActorCommand({
      args: [command],
      traceContext: null,
    });
    expect(http).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await readMailboxState(aggregateId, 1)).toEqual({
      markers: [],
      deliveries: [],
      nextCommand: null,
      producers: [],
      registrations: [],
    });
  },
);
