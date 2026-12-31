import { describe, expect, it } from '@effect/vitest';
import { resolveActorAdmission } from '@zerospin/core/actor/resolveActorAdmission';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { sha256 } from '@zerospin/core/utils/sha256';
import { encodeError, makeZerospinError } from '@zerospin/error';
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
import * as Fiber from 'effect/Fiber';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, afterEach, assert, vi } from 'vitest';

import { ServiceProjectionReposLive } from '../../src/repoServices/ServiceProjectionReposLive.ts';
import { importBranchPage } from '../../src/resourceBranch/importBranchPage.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { readReplayCommandsPage } from '../../src/ServiceChain/readReplayCommandsPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';
import type { IEvaluatedServiceCommand } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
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
        const fresh = { ...input, origin: 'direct' } as const;
        expect(
          yield* Effect.exit(
            resolveActorAdmission({ release: reservations, command: fresh }),
          ),
        ).toMatchObject({ _tag: 'Success' });
        expect(
          yield* Effect.exit(
            resolveActorAdmission({
              release: reservationsV2,
              command: { ...fresh, serviceVersion: 2, actorVersion: 2 },
            }),
          ),
        ).toMatchObject({
          cause: {
            reasons: [{ error: { code: 'command-admission-grant-invalid' } }],
          },
        });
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
                  sessionId: 'sesn_one',
                  sessionIndex: 1,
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
          _tag: 'Success' as const,
          success: role,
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
        vi.spyOn(reader, 'authorize').mockReturnValueOnce(
          Effect.succeed({ role: 'writer', permissions: [''] }),
        );
        expect(
          yield* Effect.exit(executeCommand({ ...props, command })),
        ).toMatchObject({
          cause: {
            reasons: [{ error: { code: 'session-access-unavailable' } }],
          },
        });
        expect(guardCalls).toEqual([]);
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
        assert(denied.origin === 'direct');
        expect(denied).toMatchObject({
          actorAccess: { _tag: 'ActorAccessDenied' },
          operations: [],
          outcome: {
            _tag: 'Failure',
            failure: { code: 'actor-access-denied' },
            finalizedAt: new Date(10),
          },
        });
        recordOriginalCommandOutcomeTx(chain, [1], [denied], key);

        // One delivery waits on the predecessor while another commits it and the original.
        const last = { ...third, outcome: null };
        const catchingUp = Promise.withResolvers<number>();
        const finishCatchup = Promise.withResolvers<void>();
        const catchupFailure = yield* encodeError(
          makeZerospinError('service-execution-gap'),
        );
        const racing = yield* Effect.forkChild(
          executeCommand({
            ...props,
            command: last,
            replayThrough: async index => {
              catchingUp.resolve(index);
              await finishCatchup.promise;
              return {
                result: { _tag: 'Failure', failure: catchupFailure },
                telemetry: emptyTelemetryBatch(),
              };
            },
          }),
        );
        expect(yield* Effect.promise(() => catchingUp.promise)).toBe(2);
        expect(head().serviceIndex).toBe(1);

        role = 'reader';
        const refused = yield* executeCommand({ ...props, command: next });
        assert(refused.origin === 'session');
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
            _tag: 'Failure',
            failure: { code: 'actor-guard-failed' },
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
        role = 'writer';
        const committed = yield* executeCommand({ ...props, command: last });
        assert(committed.origin === 'direct');
        expect(committed).toMatchObject({
          ...third,
          actorAccess: {
            _tag: 'Authorized',
            access: { role: 'writer', permissions: ['writer'] },
          },
        });
        expect(committed.outcome).toEqual({
          _tag: 'Success',
          success: null,
          finalizedAt: new Date(10),
        });
        expect(committed.operations).toHaveLength(1);
        role = 'removed';
        yield* TestClock.adjust(100);
        finishCatchup.resolve();
        expect(yield* Fiber.join(racing)).toEqual(committed);
        // Lose the successful reply. Re-delivery after revocation must not read or create twice.
        const recovered = yield* executeCommand({ ...props, command: last });
        assert(recovered.origin === 'direct');
        expect(recovered).toEqual(committed);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        expect(db.select().from(reservation.drizzleSchema).all()).toHaveLength(
          1,
        );
        expect(head()).toMatchObject({
          serviceIndex: 3,
          dispositionChainHash: sha256(
            JSON.stringify([
              refused.dispositionChainHash,
              3,
              third.id,
              'Success',
            ]),
          ),
        });
        const { actorAccess: _access, ...missingDecision } = recovered;
        expect(() =>
          recordOriginalCommandOutcomeTx(chain, [3], [missingDecision], key),
        ).toThrow('service-original-output-invalid');
        expect(
          (yield* readReplayCommandsPage(chain, key, { afterIndex: 0 })).rows,
        ).toHaveLength(2);
        recordOriginalCommandOutcomeTx(chain, [3], [recovered], key);
        const actorOutbox = serviceChainDbConfig.schema.actorCommandOutbox;
        const privateDeliveries = chain.select().from(actorOutbox).all();
        expect(privateDeliveries.map(row => row.sourceIndex)).toEqual([
          1, 2, 3,
        ]);
        recordOriginalCommandOutcomeTx(chain, [3], [recovered], key);
        expect(chain.select().from(actorOutbox).all()).toEqual(
          privateDeliveries,
        );
        const admittedNext = chain.transaction(tx =>
          Effect.runSync(
            appendServiceCommand(tx, {
              serviceName: key.serviceName,
              serviceVersion: 1,
              origin: 'direct',
              commandName: 'createReservation',
              contractVersion: 1,
              payload: '{"reservationId":"rsv_next","expiresAt":750}',
            }),
          ),
        );
        assert(admittedNext.origin === 'direct');
        const created = yield* executeCommand({
          ...props,
          command: { ...admittedNext, outcome: null },
        });
        expect(created.outcome._tag).toBe('Success');
        recordOriginalCommandOutcomeTx(chain, [4], [created], key);
        const { rows } = yield* readReplayCommandsPage(chain, key, {
          afterIndex: 0,
        });
        const originals = rows.map(({ row }) => {
          assert(row.origin === 'direct' || row.origin === 'session');
          return row;
        });
        expect(originals.map(row => row.actorAccess)).toEqual([
          denied.actorAccess,
          refused.actorAccess,
          committed.actorAccess,
          undefined,
        ]);

        // V2 replays with the private selection and its new guard. V3 ends support.
        let history: readonly IEvaluatedServiceCommand[] = [];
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
                    history.find(row => row.serviceIndex === serviceIndex) ??
                    null,
                },
                telemetry: emptyTelemetryBatch(),
              }),
            }),
          },
        });
        expect(reservationsV2.actors.reader.session).toBeUndefined();
        expect(reservationsV2.actors.reader.contracts).not.toHaveProperty(
          'reserve',
        );
        const denial = originals[0]!;
        const { actorAccess: _decision, ...missingReplayDecision } = denial;
        const denialReplay = yield* provisionRelease;
        for (const { reason, command, code } of [
          {
            reason: 'missing decision',
            command: missingReplayDecision,
            code: 'service-replay-original-decision-invalid',
          },
          {
            reason: 'denial with a successful outcome',
            command: { ...denial, outcome: created.outcome },
            code: 'service-replay-original-decision-invalid',
          },
          {
            reason: 'authorization with a denial outcome',
            command: { ...denial, actorAccess: refused.actorAccess! },
            code: 'service-replay-original-decision-invalid',
          },
          {
            reason: 'contract version absent from the original grant',
            command: { ...denial, contractVersion: 2 },
            code: 'command-admission-grant-invalid',
          },
          {
            reason: 'malformed original payload',
            command: { ...denial, payload: 'null' },
            code: 'decode-command-payload-failed',
          },
        ]) {
          expect(
            yield* Effect.exit(
              replayCommand({
                ...props,
                key: { ...key, serviceVersion: reservationsV2.version },
                db: denialReplay,
                source: 'pull',
                command,
              }),
            ),
            reason,
          ).toMatchObject({ cause: { reasons: [{ error: { code } }] } });
          expect(
            readServiceMaterializationHead(denialReplay).serviceIndex,
          ).toBe(0);
        }
        const unsupported = {
          outcome: {
            _tag: 'Failure',
            failure: { code: 'service-contract-unsupported' },
          },
          operations: [],
        };
        for (const { serviceRelease, expected, reservationsCreated } of [
          {
            serviceRelease: reservationsV2,
            expected: [
              {
                outcome: { _tag: 'Success' },
                operations: [{ operationName: 'create' }],
              },
              {
                outcome: {
                  _tag: 'Failure',
                  failure: { code: 'actor-guard-failed' },
                },
                operations: [],
              },
            ],
            reservationsCreated: 2,
          },
          {
            serviceRelease: reservationsV3,
            expected: [unsupported, unsupported],
            reservationsCreated: 1,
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
          for (const row of originals) {
            yield* replayCommand({ ...replay, command: row });
            const output = yield* readEvaluatedCommand({
              db: parallel,
              key: replayKey,
              command: row,
              serviceIndex: row.serviceIndex,
            });
            assert(output.origin === row.origin);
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
          expect(evaluated.slice(1, 3)).toMatchObject(expected);
          expect(evaluated[3]).toMatchObject({
            operations: [{ operationName: 'create' }],
            outcome: { _tag: 'Success' },
          });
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
                  ...originals[1]!,
                  actorAccess: {
                    _tag: 'Authorized',
                    access: { role: 'writer', permissions: ['writer'] },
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
              command: originals[0]!,
            }),
          ).toEqual(evaluated[0]);
          const materialized = readServiceMaterializationHead(parallel);
          expect(materialized.serviceIndex).toBe(4);
          expect(
            parallel.select().from(reservation.drizzleSchema).all(),
          ).toEqual(resources);

          // Reconstruct from this release's distinct output in a fresh database.
          const restored = yield* provisionRelease;
          history = [
            { ...evaluated[0]!, operations: evaluated[3]!.operations },
          ];
          expect(
            yield* Effect.exit(
              replayCommand({ ...replay, db: restored, command: denial }),
            ),
          ).toMatchObject({
            cause: {
              reasons: [
                { error: { code: 'service-evaluated-command-invalid' } },
              ],
            },
          });
          expect(readServiceMaterializationHead(restored).serviceIndex).toBe(0);
          history = evaluated;
          for (const row of originals) {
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
          history = [];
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
        const suffix = originals[2]!;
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
            _tag: 'Failure',
            failure: { code: 'actor-guard-failed' },
          },
        });
        expect(readServiceMaterializationHead(branch).serviceIndex).toBe(3);
        expect(branch.select().from(reservation.drizzleSchema).all()).toEqual(
          [],
        );
        expect(authenticateSource).not.toHaveBeenCalled();
        expect(authenticateReplay).not.toHaveBeenCalled();
        expect(replayGuard.mock.calls).toEqual([
          [input.claims.identity, input.claims.claims, 'historical-reader'],
          [input.claims.identity, input.claims.claims, 'historical-writer'],
          [input.claims.identity, input.claims.claims, 'historical-writer'],
        ]);

        // Recover each result after the release outbox has handed off its last copy.
        history = [denied, refused, committed];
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
        const materialized = head();
        history = [denied, refused, { ...committed, id: denied.id }];
        expect(
          yield* Effect.exit(executeCommand({ ...props, command: last })),
        ).toMatchObject({
          cause: {
            reasons: [{ error: { code: 'service-command-identity-mismatch' } }],
          },
        });
        history = [denied, refused];
        expect(
          yield* Effect.exit(executeCommand({ ...props, command: last })),
        ).toMatchObject({
          cause: {
            reasons: [{ error: { code: 'service-committed-result-missing' } }],
          },
        });
        expect(head()).toEqual(materialized);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        expect(db.select().from(reservation.drizzleSchema).all()).toHaveLength(
          2,
        );
      }).pipe(
        Effect.provide([
          Layer.effectContext(managedRuntime.contextEffect),
          ServiceProjectionReposLive,
        ]),
      ),
  );
});
