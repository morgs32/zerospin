import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { executeCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/executeCommand/executeCommand';
import { readEvaluatedCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/readEvaluatedCommand';
import { readPage } from '@zerospin/owner-release-worker/ServiceVersionRepo/readPage';
import { readServiceMaterializationHead } from '@zerospin/owner-release-worker/ServiceVersionRepo/readServiceMaterializationHead';
import { replayCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/replayCommands/replayCommand';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, afterEach, vi } from 'vitest';

import { ServiceProjectionReposLive } from '../../src/repoServices/ServiceProjectionReposLive.ts';
import { importBranchPage } from '../../src/resourceBranch/importBranchPage.ts';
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
import { readerV2, replayGuard } from './readerV2.ts';
import { reservations } from './reservationsV1.ts';
import { reservationsV2 } from './reservationsV2.ts';
import { reservationsV3 } from './reservationsV3.ts';
import { reservationsV4 } from './reservationsV4.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'service-originals',
  aggregates: { directory: { releases: { 1: directory } } },
  services: {
    reservations: {
      releases: {
        1: reservations,
        2: reservationsV2,
        3: reservationsV3,
        4: reservationsV4,
      },
    },
  },
});
describe('Service original execution', () => {
  const { managedRuntime } = makeConfig({ system });
  afterAll(() => managedRuntime.dispose());
  afterEach(() => {
    vi.restoreAllMocks();
    replayGuard.mockClear();
  });

  it.effect(
    'rechecks uncommitted originals in order and recovers the saved Service decision after commit',
    () =>
      Effect.gen(function* () {
        guardCalls.length = 0;
        const authenticateSource = vi.spyOn(
          reader.authentication,
          'authenticate',
        );
        const authenticateReplay = vi.spyOn(
          readerV2.authentication,
          'authenticate',
        );
        const chain = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: serviceChainDbConfig,
        });
        const provisionRelease = makeProvisionedInMemorySqljsDb({
          dbConfig: makeResourceDbConfig({
            models: { reservation },
            otherTables: serviceVersionRepoDbConfig.tables,
          }),
        });
        const db = yield* provisionRelease;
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
        const interrupted = yield* Effect.exit(
          executeCommand({
            ...props,
            command,
            commitWithRecovery: () => Effect.interrupt,
          }),
        );
        if (interrupted._tag === 'Success') {
          expect.fail('Expected an interrupted commit');
        }
        expect(
          Cause.hasInterruptsOnly(interrupted.cause),
          Cause.pretty(interrupted.cause),
        ).toBe(true);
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

        // The branch freezes V1's refused second command. Rebuilding the
        // same input with readerV2 will instead create a reservation.
        const prefix = readPage(db, reservations, null, 2);
        expect(prefix).toMatchObject({
          rows: [],
          checkpoint: {
            caughtUpThrough: 2,
            dispositionChainHash: refused.dispositionChainHash,
          },
        });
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

        // V2 keeps the private selection and admits readers in its new guard.
        // V3 keeps the executable but no longer grants it to this Actor.
        const provisionHistory = makeProvisionedInMemorySqljsDb({
          dbConfig: serviceVersionChainDbConfig,
        });
        let history: Effect.Success<typeof provisionHistory> | undefined;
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
                  success:
                    history === undefined
                      ? null
                      : readServiceCommandPage({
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
        expect(reservationsV3.contracts.reserve).toBe(
          reservations.contracts.reserve,
        );
        const unsupported = {
          outcome: {
            result: {
              _tag: 'Failure',
              failure: { code: 'service-contract-unsupported' },
            },
          },
          operations: [],
        };
        for (const { serviceRelease, expected, reservationsCreated } of [
          {
            serviceRelease: reservationsV2,
            expected: [
              {
                outcome: { result: { _tag: 'Success' } },
                operations: [{ operationName: 'create' }],
              },
              {
                outcome: {
                  result: {
                    _tag: 'Failure',
                    failure: { code: 'actor-guard-failed' },
                  },
                },
                operations: [],
              },
            ],
            reservationsCreated: 1,
          },
          {
            serviceRelease: reservationsV3,
            expected: [unsupported, unsupported],
            reservationsCreated: 0,
          },
        ]) {
          const parallel = yield* provisionRelease;
          const replayKey = { ...key, serviceVersion: serviceRelease.version };
          const replay = {
            ...props,
            key: replayKey,
            db: parallel,
            source: 'pull' as const,
          };
          const evaluated = [];
          for (const { row } of rows) {
            yield* replayCommand({ ...replay, command: row });
            const output = yield* readEvaluatedCommand({
              db: parallel,
              key: replayKey,
              command: row,
              serviceIndex: row.serviceIndex,
            });
            expect(output.actorAccess).toEqual(row.actorAccess);
            expect(output.outcome.finalizedAt).toEqual(
              row.outcome?.finalizedAt,
            );
            evaluated.push(output);
          }
          expect(evaluated[0]).toMatchObject({
            outcome: denied.outcome,
            operations: [],
          });
          expect(evaluated.slice(1)).toMatchObject(expected);
          const resources = parallel
            .select()
            .from(reservation.drizzleSchema)
            .all();
          expect(resources).toHaveLength(reservationsCreated);
          expect(
            yield* Effect.exit(
              replayCommand({
                ...replay,
                command: {
                  ...rows[0]!.row,
                  actorAccess: {
                    _tag: 'Authorized',
                    access: { role: 'reader' },
                  },
                },
              }),
            ),
          ).toMatchObject({
            cause: {
              reasons: [
                { error: { code: 'service-command-identity-mismatch' } },
              ],
            },
          });
          expect(
            yield* readEvaluatedCommand({
              db: parallel,
              key: replayKey,
              serviceIndex: 1,
              command: rows[0]!.row,
            }),
          ).toEqual(evaluated[0]);
          const materialized = readServiceMaterializationHead(parallel);
          expect(materialized.serviceIndex).toBe(3);
          expect(
            parallel.select().from(reservation.drizzleSchema).all(),
          ).toEqual(resources);

          // Reconstruct from this release's distinct output in a fresh database.
          const restored = yield* provisionRelease;
          history = yield* provisionHistory;
          yield* appendEvaluatedCommandsTx(history, {
            serviceRelease,
            commands: evaluated,
          });
          for (const { row } of rows) {
            yield* replayCommand({ ...replay, db: restored, command: row });
            expect(
              yield* readEvaluatedCommand({
                db: restored,
                key: replayKey,
                serviceIndex: row.serviceIndex,
                command: row,
              }),
            ).toEqual(evaluated[row.serviceIndex - 1]);
          }
          history = undefined;
          expect(readServiceMaterializationHead(restored)).toEqual(
            materialized,
          );
          expect(
            restored.select().from(reservation.drizzleSchema).all(),
          ).toEqual(resources);
        }

        // The branch inherits the refusal through 2. Only command 3 runs its guard.
        const branch = yield* provisionRelease;
        importBranchPage(
          branch,
          reservationsV4.models,
          null,
          prefix,
          serviceVersionRepoDbConfig.schema.materializationHead.serviceIndex,
        );
        expect(readServiceMaterializationHead(branch)).toEqual({
          serviceIndex: 2,
          dispositionChainHash: refused.dispositionChainHash,
        });
        const branchKey = { ...key, serviceVersion: reservationsV4.version };
        const suffix = rows[2]!.row;
        yield* replayCommand({
          ...props,
          db: branch,
          key: branchKey,
          command: suffix,
          source: 'pull',
        });
        expect(
          yield* readEvaluatedCommand({
            db: branch,
            key: branchKey,
            serviceIndex: 3,
            command: suffix,
          }),
        ).toMatchObject({
          operations: [],
          outcome: {
            result: {
              _tag: 'Failure',
              failure: { code: 'actor-guard-failed' },
            },
          },
        });
        expect(readServiceMaterializationHead(branch).serviceIndex).toBe(3);
        expect(branch.select().from(reservation.drizzleSchema).all()).toEqual(
          [],
        );
        expect(authenticateSource).not.toHaveBeenCalled();
        expect(authenticateReplay).not.toHaveBeenCalled();
        expect(replayGuard.mock.calls).toEqual([
          [input.claims.identity, input.claims.claims, 'reader'],
          [input.claims.identity, input.claims.claims, 'writer'],
          [input.claims.identity, input.claims.claims, 'writer'],
        ]);

        // Recover each result after the release outbox has handed off its last copy.
        history = yield* provisionHistory;
        yield* appendEvaluatedCommandsTx(history, {
          serviceRelease: reservations,
          commands: [denied, refused, committed],
        });
        db.delete(
          serviceVersionRepoDbConfig.schema.serviceVersionChainOutbox,
        ).run();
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
