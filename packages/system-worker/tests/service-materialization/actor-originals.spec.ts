import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { executeCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/executeCommand/executeCommand';
import { readServiceMaterializationHead } from '@zerospin/owner-release-worker/ServiceVersionRepo/readServiceMaterializationHead';
import { serviceVersionRepoDbConfig } from '@zerospin/owner-release-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, vi } from 'vitest';

import { ServiceProjectionReposLive } from '../../src/repoServices/ServiceProjectionReposLive.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { readReplayCommandsPage } from '../../src/ServiceChain/readReplayCommandsPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';
import { advanceDispositionChainHash } from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { appendEvaluatedCommandsTx } from '../../src/ServiceVersionChain/appendEvaluatedCommandsTx.ts';
import { readServiceCommandPage } from '../../src/ServiceVersionChain/readServiceCommandPage.ts';
import { serviceVersionChainDbConfig } from '../../src/ServiceVersionChain/serviceVersionChainDbConfig.ts';
import { directory } from '../declarations/aggregates/directoryV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { guardCalls, reader } from './readerV1.ts';
import { reservations } from './reservationsV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'service-originals',
  aggregates: { directory: { releases: { 1: directory } } },
  services: { reservations: { releases: { 1: reservations } } },
});
describe('Service original execution', () => {
  const { managedRuntime } = makeConfig({ system });
  afterAll(() => managedRuntime.dispose());

  it.effect(
    'rechecks uncommitted originals in order and recovers the saved Service decision after commit',
    () =>
      Effect.gen(function* () {
        guardCalls.length = 0;
        const chain = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: serviceChainDbConfig,
        });
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: makeResourceDbConfig({
            models: { reservation },
            otherTables: serviceVersionRepoDbConfig.tables,
          }),
        });
        const key = {
          systemId: system.name,
          serviceName: reservations.name,
          serviceVersion: 1,
        };
        const props = {
          key,
          db,
          execution: yield* Semaphore.make(1),
          commitWithRecovery: identity,
          replayThrough: async () => ({
            result: { _tag: 'Success' as const, success: undefined },
            telemetry: emptyTelemetryBatch(),
          }),
        };
        const input = {
          serviceName: key.serviceName,
          serviceVersion: 1,
          kind: 'actor',
          actorName: reader.name,
          actorVersion: 1,
          commandName: 'reserve',
          contractVersion: 1,
          payload: '{}',
          claims: {
            identity: { userId: 'alice' },
            claims: { organization: 'red' },
            expiresAt: 5,
          },
        } as const;
        const [first, second, third] = chain.transaction(
          tx =>
            [
              Effect.runSync(
                appendServiceCommand(tx, { ...input, origin: 'direct' }),
              ),
              Effect.runSync(
                appendServiceCommand(tx, {
                  ...input,
                  origin: 'session',
                  nodeId: 'node_one',
                  sessionName: 'web',
                  pushIndex: 1,
                }),
              ),
              Effect.runSync(
                appendServiceCommand(tx, { ...input, origin: 'direct' }),
              ),
            ] as const,
        );
        yield* TestClock.adjust(10);
        let role = 'writer';
        const readNamedAggregateApi = vi.fn(async () => ({
          result: { _tag: 'Success', success: role },
        }));
        Object.assign(env, { INSTANCE_ROUTER: { readNamedAggregateApi } });
        const command = { ...first, outcome: null };
        const next = { ...second, outcome: null };
        const head = () => readServiceMaterializationHead(db);
        // Interrupt at the handoff to SQL. Revocation during an outage must wait for a definitive read.
        expect(
          (yield* Effect.exit(
            executeCommand({
              ...props,
              command,
              commitWithRecovery: () => Effect.interrupt,
            }),
          ))._tag,
        ).toBe('Failure');
        expect(readNamedAggregateApi).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ aggregateId: 'red', aggregateVersion: 1 }),
          'role',
          { userId: 'alice' },
        );
        role = 'removed';
        readNamedAggregateApi.mockRejectedValueOnce(
          new Error('directory offline'),
        );
        expect(
          yield* Effect.exit(executeCommand({ ...props, command })),
        ).toMatchObject({
          cause: {
            reasons: [{ error: { code: 'session-access-unavailable' } }],
          },
        });
        expect(
          yield* Effect.exit(executeCommand({ ...props, command: next })),
        ).toMatchObject({
          cause: { reasons: [{ error: { code: 'service-execution-gap' } }] },
        });
        expect(head().serviceIndex).toBe(0);
        expect(
          db
            .select()
            .from(serviceVersionRepoDbConfig.schema.serviceVersionChainOutbox)
            .all(),
        ).toEqual([]);
        const denied = yield* executeCommand({ ...props, command });
        expect(denied).toMatchObject({
          actorAccess: { _tag: 'ActorAccessDenied' },
          operations: [],
          outcome: {
            result: {
              _tag: 'Failure',
              failure: { code: 'actor-access-denied' },
            },
          },
        });
        recordOriginalCommandOutcomeTx(chain, [1], [denied], key);
        role = 'reader';
        const refused = yield* executeCommand({ ...props, command: next });
        expect(guardCalls).toEqual([
          {
            role: 'reader',
            keys: ['access', 'claims', 'db', 'failures', 'identity', 'payload'],
          },
        ]);
        expect(refused).toMatchObject({
          actorAccess: {
            _tag: 'Authorized',
            access: { role, permissions: [role] },
          },
          operations: [],
          outcome: {
            result: {
              _tag: 'Failure',
              failure: { code: 'actor-guard-failed' },
            },
          },
        });
        recordOriginalCommandOutcomeTx(chain, [2], [refused], key);
        expect(db.select().from(reservation.drizzleSchema).all()).toEqual([]);

        // Lose the successful reply. Re-delivery after revocation must not read or create twice.
        role = 'writer';
        const last = { ...third, outcome: null };
        const committed = yield* executeCommand({ ...props, command: last });
        expect(committed.outcome.result._tag).toBe('Success');
        expect(committed.operations).toHaveLength(1);
        role = 'removed';
        yield* TestClock.adjust(100);
        const recovered = yield* executeCommand({ ...props, command: last });
        expect(recovered).toEqual(committed);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        expect(db.select().from(reservation.drizzleSchema).all()).toHaveLength(
          1,
        );
        expect(head()).toMatchObject({
          serviceIndex: 3,
          dispositionChainHash: advanceDispositionChainHash({
            previousDispositionChainHash: refused.dispositionChainHash,
            commandId: third.id,
            serviceIndex: 3,
            outcome: committed.outcome,
          }),
        });
        const { actorAccess: _access, ...missingDecision } = recovered;
        expect(() =>
          recordOriginalCommandOutcomeTx(chain, [3], [missingDecision], key),
        ).toThrow('service-original-output-invalid');
        expect(
          (yield* readReplayCommandsPage(chain, key, { afterIndex: 0 })).rows,
        ).toHaveLength(2);
        recordOriginalCommandOutcomeTx(chain, [3], [recovered], key);
        const { rows } = yield* readReplayCommandsPage(chain, key, {
          afterIndex: 0,
        });
        expect(rows.map(({ row }) => row.actorAccess)).toEqual([
          denied.actorAccess,
          refused.actorAccess,
          committed.actorAccess,
        ]);

        // Recover each result after the release outbox has handed off its last copy.
        const history = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: serviceVersionChainDbConfig,
        });
        yield* appendEvaluatedCommandsTx(history, {
          serviceRelease: reservations,
          commands: [denied, refused, committed],
        });
        db.delete(
          serviceVersionRepoDbConfig.schema.serviceVersionChainOutbox,
        ).run();
        Object.assign(env, {
          SERVICE_VERSION_CHAIN: {
            getByName: () => ({
              getEvaluatedCommand: async ({
                serviceIndex,
              }: {
                serviceIndex: number;
              }) => ({
                result: {
                  _tag: 'Success',
                  success: readServiceCommandPage({
                    db: history,
                    dbConfig: serviceVersionChainDbConfig,
                    afterIndex: serviceIndex - 1,
                    maxIndex: serviceIndex,
                  })[0]!.row,
                },
                telemetry: emptyTelemetryBatch(),
              }),
            }),
          },
        });
        expect(yield* executeCommand({ ...props, command })).toEqual(denied);
        expect(yield* executeCommand({ ...props, command: next })).toEqual(
          refused,
        );
        expect(yield* executeCommand({ ...props, command: last })).toEqual(
          committed,
        );
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        expect(db.select().from(reservation.drizzleSchema).all()).toHaveLength(
          1,
        );
      }).pipe(
        Effect.provide([
          Layer.effectContext(managedRuntime.contextEffect),
          ServiceProjectionReposLive,
        ]),
      ),
  );
});
