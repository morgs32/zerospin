import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { prepareCommandOperation } from '@zerospin/core/contracts/prepareCommandOperation';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { encodeError, makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the Shopping release's actual cross-owner command declaration.
import { userAggregateReleaseV1 } from '../../../../examples/shopping/src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the Shopping release's actual cross-owner command declaration.
import { marketplaceServiceReleaseV1 } from '../../../../examples/shopping/src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import {
  aggregateCommandProducer,
  serviceCommandProducer,
} from '../../src/commandOperations/recordedCommandProducer.ts';
import {
  validateNativeAggregateAdmission,
  validateNativeServiceAdmission,
} from '../../src/ownerOperations/validateReleaseAdmission.ts';
import { admitRecordedServiceCommand } from '../../src/ServiceChain/admitRecordedServiceCommand.ts';
import type { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';

import { accountV2 } from './accountV2.ts';
import { historyV2 } from './historyV2.ts';
import { recordAggregateValueV3 } from './recordAggregateValueV3.ts';
import { recordServiceValueV2 } from './recordServiceValueV2.ts';
import { recordServiceValueV3 } from './recordServiceValueV3.ts';
import config, { system } from './system.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});
const binding = {
  nodeId: 'node_one',
  serviceVersion: 1,
  sessionName: 'operator',
  actorName: 'operator',
  actorVersion: 1,
  claims: { identity: { userId: 'one' }, claims: { department: 'billing' } },
};
const operator = {
  ...binding,
  sessionId: 'sesn_operator',
  sessionIndex: 1,
} as const;
const directOperator = {
  origin: 'direct',
  actorName: binding.actorName,
  actorVersion: binding.actorVersion,
  claims: binding.claims,
} as const;
const sessionOperator = {
  ...operator,
  origin: 'session',
  pushIndex: 1,
} as const;
const payload = {
  reservationId: 'rsv_parent',
  expiresAt: 60_000,
  mode: 'noop',
};
const work = {
  commandName: 'performReservationWork',
  contractVersion: 1,
  serviceName: 'reservations',
  serviceVersion: 1,
  payload: JSON.stringify(payload),
};
const invalidGrant = 'command-admission-grant-invalid';
const invalidPayload = 'decode-command-payload-failed';
const actorRefusals = [
  ['unknown Actor', { actorName: 'other', payload: '{' }, invalidGrant],
  ['stale Actor', { actorVersion: 2, payload: '{' }, invalidGrant],
  ['unknown contract', { commandName: 'other', payload: '{' }, invalidGrant],
  ['stale contract', { contractVersion: 2, payload: '{' }, invalidGrant],
  [
    'Auditor using Operator’s grant',
    { actorName: 'auditor', payload: '{' },
    invalidGrant,
  ],
  ['invalid JSON on a granted contract', { payload: '{' }, invalidPayload],
] as const;

describe.each([directOperator, sessionOperator])(
  'Service release $origin admission',
  actor => {
    it.each(actorRefusals)(
      'checks the grant before decoding (%s)',
      async (_, change, code) => {
        const command = { ...work, ...actor, ...change };
        const release = env[getOwnerReleaseBindingName(command)]!;
        const { result } = await release.validateServiceAdmission(
          getInstanceSystemId(),
          command,
        );
        expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
      },
    );
  },
);

it.each([
  ['unknown Service', { serviceName: 'other' }],
  ['missing release', { serviceVersion: 2 }],
] as const)('preserves the native refusal for %s', async (_, change) => {
  const command = { ...work, ...sessionOperator, ...change };
  await expect(
    Effect.runPromise(validateNativeServiceAdmission(command, system)),
  ).rejects.toMatchObject({ code: 'admission-contract-not-found' });
});

function readAdmission(chain: ServiceChain) {
  const { db, schema } = chain;
  return {
    commands: db
      .select()
      .from(schema.commands)
      .orderBy(schema.commands.serviceIndex)
      .all(),
    producers: db.select().from(schema.nodeProducers).all(),
    position: db.select().from(schema.admissionPosition).get(),
    checkpoints: db.select().from(schema.recordedCommandCheckpoints).all(),
  };
}

describe('ServiceChain admission', () => {
  const spec = makeSystemSpec({ system });
  const reservations = () =>
    env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/reservations`);
  beforeEach(async () => {
    // Keep recovery alarms beyond the inspection window.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect((await catalog.initialize()).result._tag).toBe('Success');
  });

  it.each([
    ...actorRefusals,
    ['missing release', { serviceVersion: 2 }, 'system-spec-not-accepted'],
    [
      'expired facts',
      { claims: { ...binding.claims, expiresAt: 1 } },
      'session-access-expired',
    ],
    [
      'credentials',
      { claims: { ...binding.claims, credentials: 'forbidden' } },
      'system-command-input-invalid',
    ],
    [
      'Node coordinates',
      { nodeId: binding.nodeId },
      'system-command-input-invalid',
    ],
  ] as const)(
    'declines direct Service commands with %s without appending',
    async (_, change, code) => {
      const chain = reservations();
      const before = await runInDurableObject(chain, readAdmission);
      const refused = await chain.admitDirectCommand({
        command: { ...work, ...directOperator, ...change },
      });
      expect(refused.result).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
      expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
    },
  );

  it('keeps Actor and trusted direct Service grants distinct with fresh IDs and no producer', async () => {
    const chain = reservations();
    const command = { ...work, ...directOperator };
    const trusted = { ...work, origin: 'direct' } as const;
    const before = await runInDurableObject(chain, readAdmission);
    for (const evidence of [
      { actorName: command.actorName, actorVersion: command.actorVersion },
      { claims: command.claims },
      { kind: 'system' },
    ]) {
      const refused = await chain.admitDirectCommand({
        command: { ...trusted, ...evidence },
      });
      expect(refused.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'system-command-input-invalid' },
      });
    }
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);

    const { result } = await chain.admitDirectCommand({ command });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    expect(
      (await chain.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { ...command, id: result.success.id, serviceIndex: 1 },
    });

    const admission = await chain.admitDirectCommand({ command: trusted });
    if (admission.result._tag === 'Failure')
      expect.fail(admission.result.failure.message);
    const trustedId = admission.result.success.id;
    expect(trustedId).not.toBe(result.success.id);
    const retained = await chain.getServiceCommand({ serviceIndex: 2 });
    if (retained.result._tag === 'Failure')
      expect.fail(retained.result.failure.message);
    expect(retained.result.success).toMatchObject({
      ...trusted,
      id: trustedId,
      serviceIndex: 2,
    });
    for (const field of ['kind', 'actorName', 'actorVersion', 'claims']) {
      expect(retained.result.success).not.toHaveProperty(field);
    }
    expect((await runInDurableObject(chain, readAdmission)).producers).toEqual(
      [],
    );
  });

  it.each(['session', 'direct'] as const)(
    'checks the protected Service author before %s admission',
    async origin => {
      const chain = env.SERVICE_CHAIN.getByName(
        `sc_${getInstanceSystemId()}/audit`,
      );
      const actor = {
        actorName: 'author',
        actorVersion: 1,
        serviceVersion: 1,
        claims: { identity: { userId: 'one' }, claims: {} },
      };
      const node = { nodeId: 'node_author', sessionName: 'author' };
      if (origin === 'session') {
        expect(
          (await chain.registerNode({ ...actor, ...node, create: true })).result
            ._tag,
        ).toBe('Success');
      }
      const before = await runInDurableObject(chain, readAdmission);
      for (const [payload, code] of [
        ['{}', 'decode-command-payload-failed'],
        ['{"authorId":"other"}', 'command-payload-identity-mismatch'],
        ['{"authorId":"one"}', null],
      ] as const) {
        const command = {
          ...actor,
          serviceName: 'audit',
          commandName: 'recordAuthor',
          contractVersion: 1,
          payload,
        } as const;
        const reply =
          origin === 'session'
            ? await chain.admitFromServiceNode({
                commands: [
                  {
                    ...command,
                    ...node,
                    sessionId: 'sesn_author',
                    sessionIndex: 1,
                    pushIndex: 1,
                  },
                ],
              })
            : await chain.admitDirectCommand({
                command: { ...command, origin },
              });
        if (code !== null) {
          expect(reply.result).toMatchObject({
            _tag: 'Failure',
            failure: { code },
          });
          expect(await runInDurableObject(chain, readAdmission)).toEqual(
            before,
          );
        } else {
          expect(reply.result._tag).toBe('Success');
          expect(
            (await chain.getServiceCommand({ serviceIndex: 1 })).result,
          ).toMatchObject({ success: { ...command, origin, serviceIndex: 1 } });
        }
      }
    },
  );

  it('rejects credentials before writing a Node registration', async () => {
    const chain = reservations();
    const before = await runInDurableObject(chain, readAdmission);
    const claims = { ...binding.claims, credentials: 'forbidden' };
    const reply = await chain.registerNode({
      ...binding,
      claims,
      create: true,
    });
    expect(reply.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-node-registration-invalid' },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  });

  it('requires local Node registration before the first push', async () => {
    const chain = reservations();
    expect(
      (await chain.registerNode({ ...binding, create: false })).result,
    ).toEqual({ _tag: 'Success', success: false });
    const registered = { _tag: 'Success', success: true };
    const registration = { ...binding, create: true };
    expect((await chain.registerNode(registration)).result).toEqual(registered);
    expect((await chain.registerNode(registration)).result).toEqual(registered);
    await runInDurableObject(chain, instance =>
      withEnv({ ...env, ZEROSPIN_LOCAL_DEVELOPMENT: 'true' }, async () => {
        const before = readAdmission(instance);
        expect(before.producers).toEqual([
          {
            ...binding,
            claims: JSON.stringify(binding.claims),
            lastPushIndex: 0,
            lastCommandId: null,
          },
        ]);
        const command = {
          ...work,
          ...operator,
          pushIndex: 1,
        };
        const stale = { ...command, nodeId: 'node_stale' };
        expect(
          (await instance.admitFromServiceNode({ commands: [stale] })).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'node-producer-not-registered' },
        });
        expect(readAdmission(instance)).toEqual(before);
        expect(
          (await instance.admitFromServiceNode({ commands: [command] })).result,
        ).toEqual({
          _tag: 'Success',
          success: [
            {
              _tag: 'Admitted',
              id: expect.stringMatching(/^cmd_reservations_/),
            },
          ],
        });
      }),
    );
  });

  it.each([
    ['service version', { serviceVersion: 2 }],
    ['session', { sessionName: 'other' }],
    ['Actor name', { actorName: 'other' }],
    ['Actor version', { actorVersion: 2 }],
    ['user', { claims: { ...binding.claims, identity: { userId: 'two' } } }],
  ] as const)(
    'requires the registered %s on lookup, retry and fresh push',
    async (_, changed) => {
      const chain = reservations();
      const command = { ...work, ...operator, pushIndex: 1 };
      expect(
        (await chain.admitFromServiceNode({ commands: [command] })).result._tag,
      ).toBe('Success');
      const before = await runInDurableObject(chain, readAdmission);
      const denial = {
        _tag: 'Failure',
        failure: { code: 'node-admission-identity-mismatch' },
      };
      expect(
        (await chain.registerNode({ ...binding, ...changed, create: false }))
          .result,
      ).toMatchObject(denial);
      expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
      for (const pushIndex of [1, 2]) {
        const commands = [{ ...command, ...changed, pushIndex }];
        expect(
          (await chain.admitFromServiceNode({ commands })).result,
        ).toMatchObject(denial);
        expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
      }
    },
  );

  const invalid = 'service-admission-encode-failed';
  const invalidClaims = 'service-command-claims-invalid';
  const observation = {
    commandName: 'recordReservationObservation',
    payload: JSON.stringify({
      payload: { reservationId: 'rsv_parent' },
      outcome: { _tag: 'Success', success: null, recordedAt: new Date(1000) },
    }),
  };
  it.each([
    ['wrong Service', { serviceName: 'other' }, invalid],
    ['assigned id', { id: 'cmd_conflict' }, invalid],
    ['missing Node', { nodeId: null }, invalid],
    ['missing session', { sessionName: null }, invalid],
    ['invalid session ID', { sessionId: 'node_other' }, invalid],
    ['missing session index', { sessionIndex: undefined }, invalid],
    ['missing position', { pushIndex: null }, invalid],
    ['direct origin supplied by Node', { origin: 'direct' }, invalid],
    [
      'forged external outcome',
      {
        origin: 'continuation',
        sourceIndex: 1,
        operationIndex: 0,
        externalOutcome: {
          _tag: 'Success',
          success: null,
          recordedAt: new Date(0),
        },
      },
      invalid,
    ],
    ...actorRefusals,
    ['missing claim', { claims: { userId: 'one' } }, invalidClaims],
    [
      'extra claim',
      { claims: { ...binding.claims, admin: true } },
      invalidClaims,
    ],
    ['ungranted contract', observation, invalidGrant],
    [
      'external contract',
      { commandName: 'recordReservationWork' },
      invalidGrant,
    ],
    ['incomplete payload', { payload: '{}' }, invalidPayload],
    [
      'excess payload',
      { payload: JSON.stringify({ ...payload, extra: 1 }) },
      invalidPayload,
    ],
  ] as const)('rejects a fresh Node push with %s', async (_, changed, code) => {
    const chain = reservations();
    const before = await runInDurableObject(chain, readAdmission);
    const command = { ...work, ...operator, pushIndex: 1, ...changed };
    // Send malformed input to the RPC decoder without asserting a valid wire type.
    const { result } = await Reflect.apply(chain.admitFromServiceNode, chain, [
      { commands: [command] },
    ]);
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  });

  it('acknowledges a full page of retries but rejects a 65th entry', async () => {
    const chain = reservations();
    const command = { ...work, ...operator, pushIndex: 1 };
    const { result } = await chain.admitFromServiceNode({
      commands: [command],
    });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    const before = await runInDurableObject(chain, readAdmission);
    const commands = Array.from({ length: 64 }, () => command);
    const full = await chain.admitFromServiceNode({ commands });
    expect(full.result).toEqual({
      _tag: 'Success',
      success: commands.map(() => result.success[0]),
    });
    const oversized = await chain.admitFromServiceNode({
      commands: [...commands, { ...command, pushIndex: 2 }],
    });
    expect(oversized.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-admission-batch-too-large' },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  });

  it('refuses to acknowledge a retry with a damaged producer checkpoint', async () => {
    await runInDurableObject(reservations(), async chain => {
      const commands = [{ ...work, ...operator, pushIndex: 1 }];
      expect((await chain.admitFromServiceNode({ commands })).result._tag).toBe(
        'Success',
      );
      chain.db
        .update(chain.schema.nodeProducers)
        .set({ lastCommandId: null })
        .run();
      const before = readAdmission(chain);
      expect(
        (await chain.admitFromServiceNode({ commands })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'node-admission-checkpoint-invalid' },
      });
      expect(readAdmission(chain)).toEqual(before);
    });
  });

  it.each([
    {
      reason: 'identity switch in the transaction',
      next: { pushIndex: 2, sessionName: 'other' },
      failure: { code: 'node-admission-identity-mismatch' },
    },
    {
      reason: 'gap during validation',
      next: { pushIndex: 3 },
      failure: {
        code: 'node-admission-index-mismatch',
        extra: { expectedPushIndex: 2 },
      },
    },
  ])('commits neither push after a $reason', async ({ next, failure }) => {
    const chain = reservations();
    const before = await runInDurableObject(chain, readAdmission);
    const first = { ...work, ...operator, pushIndex: 1 };
    const commands = [first, { ...first, ...next }];
    const { result } = await chain.admitFromServiceNode({ commands });
    expect(result).toMatchObject({ _tag: 'Failure', failure });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  });

  it('rejects changed input at a covered position without advancing the producer', async () => {
    const chain = reservations();
    const submitted = { ...work, ...operator, pushIndex: 1 };
    const first = await chain.admitFromServiceNode({ commands: [submitted] });
    expect(first.result._tag).toBe('Success');
    const before = await runInDurableObject(chain, readAdmission);
    const retry = await chain.admitFromServiceNode({
      commands: [{ ...submitted, payload: work.payload + ' ' }],
    });
    expect(retry.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'node-admission-conflict' },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  });

  it('preserves independent producer positions and retry ids after pruning', async () => {
    const chain = reservations();
    const first = { ...work, ...operator, pushIndex: 1 };
    const second = { ...first, sessionIndex: 2, pushIndex: 2 };
    const other = {
      ...first,
      nodeId: 'node_two',
      sessionId: 'sesn_other' as const,
    };
    const commands = [first, second, other];
    const { result } = await chain.admitFromServiceNode({ commands });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    const admitted = result.success;
    const before = await runInDurableObject(chain, readAdmission);
    expect(before.commands).toMatchObject(
      commands.map(({ actorName, nodeId, pushIndex }, index) => ({
        origin: 'session',
        actorName,
        nodeId,
        pushIndex,
        serviceIndex: index + 1,
      })),
    );
    const ids = before.commands.map(row => row.id);
    expect(new Set(ids).size).toBe(3);
    expect(admitted).toEqual(ids.map(id => ({ _tag: 'Admitted', id })));

    expect((await chain.executeCommandsThrough(3)).result._tag).toBe('Success');
    await expect
      .poll(async () => {
        await chain.onAlarm();
        return runInDurableObject(
          chain,
          ({ db, schema }) =>
            db.select().from(schema.finalizedPosition).get()
              ?.compactedThroughIndex,
        );
      })
      .toBe(3);
    const renewed = {
      ...second,
      claims: { ...binding.claims, claims: { department: 'other' } },
    };
    expect(
      (await chain.admitFromServiceNode({ commands: [first, renewed, other] }))
        .result,
    ).toEqual({
      _tag: 'Success',
      success: [{ _tag: 'AlreadyAdmitted' }, admitted[1], admitted[2]],
    });
    expect(
      (await chain.getServiceCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { ...second, origin: 'session', id: ids[1], serviceIndex: 2 },
    });
    expect(
      (
        await chain.admitFromServiceNode({
          commands: [{ ...first, payload: 'invalid fresh payload' }],
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'node-admission-conflict' },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual({
      ...before,
      commands: [],
    });
  });

  it('enforces unique Node positions in storage', async () => {
    await runInDurableObject(reservations(), async chain => {
      const command = { ...work, ...operator, pushIndex: 1 };
      expect(
        (await chain.admitFromServiceNode({ commands: [command] })).result._tag,
      ).toBe('Success');
      const before = readAdmission(chain);
      expect(before.commands).toHaveLength(1);
      const first = before.commands[0]!;
      expect(() =>
        chain.db
          .insert(chain.schema.commands)
          .values({ ...first, id: 'cmd_duplicate', serviceIndex: 2 })
          .run(),
      ).toThrow(
        expect.objectContaining({
          cause: expect.objectContaining({
            message: expect.stringContaining(
              'UNIQUE constraint failed: commands.nodeId, commands.pushIndex',
            ),
          }),
        }),
      );
      expect(readAdmission(chain)).toEqual(before);
    });
  });

  const shoppingSpec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      aggregates: { user: { releases: { 1: userAggregateReleaseV1 } } },
      services: {
        marketplace: {
          releases: { 1: marketplaceServiceReleaseV1 },
          scheduleDispatcher: 1,
        },
      },
    }),
  });
  const submission = {
    userId: 'user_shop',
    cartId: 'crt_checkout',
    submissionId: 'csb_checkout',
    items: [{ cartItemId: 'cit_shirt', productId: 'prd_shirt', quantity: 1 }],
    promotion: { promotion: 'half-off', reservationId: 'prv_checkout' },
    maximumTotal: 5000,
  } as const;
  const encodedSubmission = {
    ...submission,
    items: JSON.stringify(submission.items),
    promotion: JSON.stringify(submission.promotion),
  };
  const marketplaceAddress = { serviceName: 'marketplace', serviceVersion: 1 };
  const marketplaceChain = () =>
    env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/marketplace`);
  const checkoutSource = aggregateCommandProducer.address({
    systemId: getInstanceSystemId(),
    aggregateName: 'user',
    aggregateId: submission.userId,
  });
  const checkoutPosition = { sourceIndex: 4, operationIndex: 2 };

  const request = {
    ...marketplaceAddress,
    commandName: 'placeOrder',
    contractVersion: 1,
    payload: JSON.stringify(encodedSubmission),
  };
  const checkPlacementAdmission = async (
    run: (
      admit: (evidence: typeof shoppingSpec) => Promise<unknown>,
      command: typeof request,
    ) => Promise<void>,
  ) => {
    const chain = marketplaceChain();
    await chain.awaitStartup();
    await runInDurableObject(chain, async instance => {
      const { db, key, repoAlarms } = instance;
      const delivery = {
        key,
        command: request,
        source: checkoutSource,
        position: checkoutPosition,
        commitWithRecovery: repoAlarms.commitWithRecovery,
      };
      const before = readAdmission(instance);
      await run(
        evidence =>
          config.managedRuntime.runPromise(
            admitRecordedServiceCommand(db, delivery, evidence),
          ),
        request,
      );
      expect(readAdmission(instance)).toEqual(before);
    });
  };

  it('refuses a registered Shopping command without the Marketplace system grant', async () => {
    const missingGrant = structuredClone(shoppingSpec);
    const grants =
      missingGrant.services.marketplace!.releases[1]!.trustedContracts;
    expect(Reflect.deleteProperty(grants, 'placeOrder')).toBe(true);
    await checkPlacementAdmission(async (admit, command) => {
      const refused = await admit(missingGrant);
      expect(refused).toEqual({
        _tag: 'AdmissionRefused',
        destination: {
          serviceName: 'marketplace',
          systemId: getInstanceSystemId(),
        },
        source: checkoutSource,
        position: checkoutPosition,
        command,
        diagnostic: 'command-admission-grant-invalid',
      });
    });
  });

  it('keeps the placement operation pending when the command declaration is missing', async () => {
    const incomplete = structuredClone(shoppingSpec);
    const contracts = incomplete.services.marketplace!.contractVersions;
    expect(Reflect.deleteProperty(contracts, 'placeOrder')).toBe(true);
    await checkPlacementAdmission(async admit => {
      await expect(admit(incomplete)).rejects.toMatchObject({
        code: 'command-admission-contract-unavailable',
      });
    });
  });

  // 1. Freeze the placement operation. 2. Admit it. 3. Retry after eviction.
  it("admits Shopping's frozen placeOrder once when AggregateChain repeats delivery", async () => {
    // 1. Resolve the operation from the checkout extension.
    const { checkout } = userAggregateReleaseV1.extensions;
    const operation = await Effect.runPromise(
      checkout.operations.placeOrder.make({
        payload: submission,
      }),
    );
    const recorded = await Effect.runPromise(
      prepareCommandOperation({
        declaration: { commandName: 'checkout', extension: true },
        sourceRelease: userAggregateReleaseV1,
        operation,
      }),
    );
    if (recorded.type !== 'service') {
      throw new Error('Expected a Service command');
    }
    expect(recorded.continuation).toEqual({
      ownerVersion: 1,
      declaration: {
        commandName: 'checkout',
        extension: true,
        operationKey: 'placeOrder',
      },
    });
    const { command } = recorded;
    expect(command).toMatchObject({
      ...marketplaceAddress,
      commandName: 'placeOrder',
      contractVersion: 1,
    });
    expect(JSON.parse(command.payload)).toEqual(encodedSubmission);

    // 2. Admit the recorded Marketplace command at its original position.
    const chain = marketplaceChain();
    await chain.awaitStartup();
    const delivery = {
      command,
      source: checkoutSource,
      position: checkoutPosition,
    };
    const first = await runInDurableObject(chain, ({ db, key, repoAlarms }) =>
      config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            key,
            commitWithRecovery: repoAlarms.commitWithRecovery,
          },
          shoppingSpec,
        ),
      ),
    );

    if ('_tag' in first) expect.fail(first.diagnostic);
    // 3. Lose the acknowledgement and recover from the durable position.
    await evictDurableObject(chain);
    await chain.awaitStartup();
    await runInDurableObject(chain, async instance => {
      const { db, key, repoAlarms } = instance;
      const retry = await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            key,
            commitWithRecovery: repoAlarms.commitWithRecovery,
          },
          shoppingSpec,
        ),
      );
      expect(retry).toEqual(first);
      expect(readAdmission(instance)).toMatchObject({
        commands: [
          {
            ...checkoutPosition,
            source: checkoutSource,
            id: first.id,
            serviceIndex: 1,
            serviceVersion: 1,
            commandName: 'placeOrder',
            contractVersion: 1,
            payload: command.payload,
            origin: 'operation',
            claims: null,
            sessionName: null,
            nodeId: null,
            pushIndex: null,
          },
        ],
        position: { lastIndex: 1 },
        checkpoints: [
          { source: checkoutSource, ...checkoutPosition, destinationIndex: 1 },
        ],
        producers: [],
      });
    });
  });

  it.each([
    ['serviceName', { serviceName: 'other' }],
    ['serviceVersion', { serviceVersion: 2 }],
    ['commandName', { commandName: 'other' }],
    ['contractVersion', { contractVersion: 2 }],
    ['payload', { payload: work.payload + ' ' }],
  ] as const)(
    'rejects a changed recorded %s before reassigning a position',
    async (_, changed) => {
      const chain = reservations();
      const command = work;
      const delivery = {
        source: { systemId: getInstanceSystemId(), serviceName: 'origin' },
        position: { sourceIndex: 1, operationIndex: 0 },
        command,
      };
      expect((await chain.admitFromServiceChain(delivery)).result._tag).toBe(
        'Success',
      );
      const before = await runInDurableObject(chain, readAdmission);
      const retry = { ...delivery, command: { ...command, ...changed } };
      expect((await chain.admitFromServiceChain(retry)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-recorded-command-conflict' },
      });
      expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
    },
  );

  it.each([
    [
      'empty service name',
      { source: { serviceName: '' }, command: {} },
      'service-command-producer-invalid',
    ],
    [
      'wrong destination',
      { source: {}, command: { serviceName: 'other' } },
      'service-command-scope-mismatch',
    ],
  ] as const)(
    'keeps the recorded checkpoint unchanged on %s',
    async (_, change, code) => {
      const chain = reservations();
      const before = await runInDurableObject(chain, readAdmission);
      const delivery = {
        source: {
          systemId: getInstanceSystemId(),
          serviceName: 'origin',
          ...change.source,
        },
        position: { sourceIndex: 1, operationIndex: 0 },
        command: { ...work, ...change.command },
      };
      expect(
        (await chain.admitFromServiceChain(delivery)).result,
      ).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
    },
  );

  it('returns the exact ungranted Service operation without producer progress', async () => {
    const chain = reservations();
    const before = await runInDurableObject(chain, readAdmission);
    const systemId = getInstanceSystemId();
    const delivery = {
      source: { systemId, serviceName: 'origin' },
      position: { sourceIndex: 1, operationIndex: 0 },
      command: { ...work, ...observation },
    };
    expect((await chain.admitFromServiceChain(delivery)).result).toEqual({
      _tag: 'Success',
      success: {
        _tag: 'AdmissionRefused',
        destination: { systemId, serviceName: 'reservations' },
        source: JSON.stringify([systemId, 'origin']),
        position: delivery.position,
        command: delivery.command,
        diagnostic: 'command-admission-grant-invalid',
      },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  });

  it('leaves an invalid Service validation reply pending without advancing the producer', async () => {
    const chain = reservations();
    await chain.awaitStartup();
    const delivery = {
      source: { systemId: getInstanceSystemId(), serviceName: 'origin' },
      position: { sourceIndex: 1, operationIndex: 0 },
      command: work,
    };
    const binding = getOwnerReleaseBindingName(work);
    await runInDurableObject(chain, async instance => {
      const before = readAdmission(instance);
      const reply = await withEnv(
        {
          ...env,
          [binding]: {
            validateServiceAdmission: () =>
              Promise.resolve({
                result: { _tag: 'Success', success: { granted: false } },
                telemetry: emptyTelemetryBatch(),
              }),
          },
        },
        () => instance.admitFromServiceChain(delivery),
      );
      expect(reply).toMatchObject({
        result: {
          _tag: 'Failure',
          failure: { code: 'command-admission-release-unavailable' },
        },
      });
      expect(readAdmission(instance)).toEqual(before);
    });
  });

  it('leaves a remote grant error retryable when the pinned Service release grants the command', async () => {
    const chain = reservations();
    await chain.awaitStartup();
    const delivery = {
      source: { systemId: getInstanceSystemId(), serviceName: 'origin' },
      position: { sourceIndex: 1, operationIndex: 0 },
      command: work,
    };
    const failure = await Effect.runPromise(
      encodeError(makeZerospinError('command-admission-grant-invalid')),
    );
    const binding = getOwnerReleaseBindingName(work);
    await runInDurableObject(chain, async instance => {
      const before = readAdmission(instance);
      const reply = await withEnv(
        {
          ...env,
          [binding]: {
            validateServiceAdmission: () =>
              Promise.resolve({
                result: { _tag: 'Failure', failure },
                telemetry: emptyTelemetryBatch(),
              }),
          },
        },
        () => instance.admitFromServiceChain(delivery),
      );
      expect(reply).toMatchObject({ result: { _tag: 'Failure', failure } });
      expect(readAdmission(instance)).toEqual(before);
    });
    expect((await chain.admitFromServiceChain(delivery)).result).toMatchObject({
      _tag: 'Success',
      success: { destinationIndex: 1 },
    });
  });

  // 1. Pause the refusal. 2. Admit the same operation. 3. Resume the refusal and retry.
  it('recovers a concurrent assignment before deciding a changed grant', async () => {
    const chain = reservations();
    await chain.awaitStartup();
    const denied = structuredClone(spec);
    const grants = denied.services.reservations!.releases[1]!.trustedContracts;
    expect(Reflect.deleteProperty(grants, work.commandName)).toBe(true);
    await runInDurableObject(chain, async instance => {
      const { db, key, repoAlarms } = instance;
      const delivery = {
        key,
        source: serviceCommandProducer.address({
          systemId: key.systemId,
          serviceName: 'dispatcher',
        }),
        position: { sourceIndex: 5, operationIndex: 2 },
        command: work,
        commitWithRecovery: repoAlarms.commitWithRecovery,
      };
      // 1 — Pause just before the destination transaction.
      const readyToRefuse = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const paused = config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            commitWithRecovery: transaction =>
              Effect.promise(() => {
                readyToRefuse.resolve();
                return resume.promise;
              }).pipe(
                Effect.andThen(repoAlarms.commitWithRecovery(transaction)),
              ),
          },
          denied,
        ),
      );
      // 2 — A concurrent admission commits the assignment first.
      await readyToRefuse.promise;
      const assigned = await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(db, delivery, spec),
      );
      // 3 — Both the paused attempt and the next retry recover this assignment.
      resume.resolve();
      expect(assigned).toMatchObject({
        destinationIndex: 1,
        id: expect.any(String),
      });
      expect(await paused).toEqual(assigned);
      expect(
        await config.managedRuntime.runPromise(
          admitRecordedServiceCommand(db, delivery, denied),
        ),
      ).toEqual(assigned);
      expect(readAdmission(instance).commands).toHaveLength(1);
      expect(readAdmission(instance).checkpoints).toEqual([
        { source: delivery.source, ...delivery.position, destinationIndex: 1 },
      ]);
    });
  });

  it('recovers only the latest sparse assignment at capacity without a fresh grant', async () => {
    await runInDurableObject(reservations(), async chain => {
      const { db, key, repoAlarms } = chain;
      const source = serviceCommandProducer.address({
        systemId: key.systemId,
        serviceName: 'origin',
      });
      const delivery = {
        key,
        source,
        command: work,
        commitWithRecovery: repoAlarms.commitWithRecovery,
      };
      const { managedRuntime } = config;
      for (let index = 1; index <= 64; index++) {
        const position = { sourceIndex: index * 3, operationIndex: 2 };
        await managedRuntime.runPromise(
          admitRecordedServiceCommand(db, { ...delivery, position }, spec),
        );
      }
      const before = readAdmission(chain);
      const latest = { sourceIndex: 192, operationIndex: 2 };
      expect(before.checkpoints).toEqual([
        { source, ...latest, destinationIndex: 64 },
      ]);
      expect(before.commands).toHaveLength(64);
      for (const position of [
        { sourceIndex: 189, operationIndex: 2 },
        { sourceIndex: 192, operationIndex: 1 },
      ]) {
        await expect(
          managedRuntime.runPromise(
            admitRecordedServiceCommand(
              db,
              { ...delivery, position },
              undefined,
            ),
          ),
        ).rejects.toMatchObject({ code: 'recorded-command-position-stale' });
        expect(readAdmission(chain)).toEqual(before);
      }
      const next = {
        ...delivery,
        position: { sourceIndex: 195, operationIndex: 0 },
      };
      await expect(
        managedRuntime.runPromise(admitRecordedServiceCommand(db, next, spec)),
      ).rejects.toMatchObject({
        code: 'service-admission-backlog-full',
        extra: { retryable: true },
      });
      expect(readAdmission(chain)).toEqual(before);
      const retry = { ...delivery, position: latest };
      expect(
        await managedRuntime.runPromise(
          admitRecordedServiceCommand(db, retry, undefined),
        ),
      ).toEqual({
        acknowledgedSourceIndex: 192,
        acknowledgedOperationIndex: 2,
        destinationIndex: 64,
        id: before.commands[63]!.id,
      });
      expect(readAdmission(chain)).toEqual(before);
    });
  });
});

describe('admission against a release with omitted contract versions', () => {
  const replaySystem = makeSystem({
    name: 'historical-admission',
    aggregates: { account: { releases: { 2: accountV2 } } },
    services: { history: { releases: { 2: historyV2 } } },
  });
  const original = {
    origin: 'direct' as const,
    commandName: 'recordValue',
    contractVersion: 1,
    payload: '{"value":7}',
  };
  const fresh = { payload: '{"value":"fresh"}' };
  it('retains both earlier and later codecs in the registered Service inventory', async () => {
    const spec = makeSystemSpec({ system: replaySystem });
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const { result } = await catalog.getAcceptedSystemSpec(spec.hash);
    if (result._tag === 'Failure' || !result.success) {
      expect.fail('Missing registered Service inventory');
    }
    expect(
      Object.keys(
        result.success.services.history!.contractVersions.recordValue!,
      ),
    ).toEqual(['1', '2', '3']);
  });
  it('requires v3 for fresh Aggregate commands and adapts v1 through v2 on replay', async () => {
    const command = {
      ...original,
      id: 'cmd_history' as const,
      aggregateId: 'acc_history',
      aggregateName: 'account',
      aggregateVersion: 2,
    };
    await expect(
      Effect.runPromise(
        validateNativeAggregateAdmission(command, replaySystem),
      ),
    ).rejects.toMatchObject({ code: 'aggregate-chain-command-invalid' });
    await Effect.runPromise(
      validateNativeAggregateAdmission(
        { ...command, ...fresh, contractVersion: 3 },
        replaySystem,
      ),
    );
    expect(
      await Effect.runPromise(
        decodeAndAdaptPayload(recordAggregateValueV3, { command }),
      ),
    ).toEqual({ value: '7' });
  });
  it.each([
    { direction: 'older', input: original, expected: '7' },
    {
      direction: 'newer',
      input: {
        ...original,
        contractVersion: recordServiceValueV3.version,
        payload: '{"value":"future"}',
      },
      expected: 'future',
    },
  ])(
    'requires v2 for fresh Service commands and adapts $direction input on replay',
    async ({ input, expected }) => {
      const command = {
        ...input,
        id: 'cmd_history' as const,
        serviceName: 'history',
        serviceVersion: 2,
      };
      await expect(
        Effect.runPromise(
          validateNativeServiceAdmission(command, replaySystem),
        ),
      ).rejects.toMatchObject({ code: 'admission-contract-not-found' });
      await Effect.runPromise(
        validateNativeServiceAdmission(
          { ...command, ...fresh, contractVersion: 2 },
          replaySystem,
        ),
      );
      expect(
        await Effect.runPromise(
          decodeAndAdaptPayload(recordServiceValueV2, { command }),
        ),
      ).toEqual({ value: expected });
    },
  );
});
