import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { finalizeCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommand';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import { expect, it, vi } from 'vitest';

import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import { readAggregateMaterializationHead } from '../../src/AggregateVersionRepo/readAggregateMaterializationHead.ts';
import { AggregateProjectionReposLive } from '../../src/repoServices/AggregateProjectionReposLive.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { memberV2 } from './memberV2.ts';
import { stagedPayloads } from './stagedPayloads.ts';
import config, { system } from './system.ts';
import { teamV2 } from './teamV2.ts';

// Only the recovery placement exposes a second Team release namespace.
function hasRestoreRepo(
  bindings: Cloudflare.Env,
): bindings is Cloudflare.Env & {
  TEAM_RESTORE_REPO: typeof env.AGGREGATE_VERSION_REPO;
} {
  return 'TEAM_RESTORE_REPO' in bindings;
}

/*
 * 1. Commit a member and interrupt the next original before its transaction.
 * 2. Distinguish temporary policy failure from revocation at the same position.
 * 3. Lose a successful execution reply and retry after permission changes.
 * 4. Apply historical input locally without consulting present authority or copying again.
 */
it('rechecks interrupted V2 originals but preserves committed and historical senders', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
  await Effect.runPromise(readRpcEnvelope(await catalog.initialize()));
  const address = {
    aggregateId: 'red',
    aggregateName: 'team',
    aggregateVersion: 2,
  };
  const key = { systemId: getInstanceSystemId(), ...address };
  const repo = Effect.runSync(AggregateVersionRepo.getRepo({ key }));
  await Effect.runPromise(readRpcEnvelope(await repo.awaitStartup()));
  const messages = teamV2.models.message.drizzleSchema;
  using authenticate = vi.spyOn(memberV2.authentication, 'authenticate');
  using authorize = vi.spyOn(memberV2, 'authorize');
  const history = await runInDurableObject(repo, (instance, { storage }) => {
    if (!(instance instanceof AggregateVersionRepo)) {
      expect.fail('Expected the local Team Repo');
    }
    return config.managedRuntime.runPromise(
      Effect.gen(function* () {
        const { db, key, schema } = instance;
        const execution = yield* Semaphore.make(1);
        const props = {
          db,
          key,
          execution,
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          // Keep publication pending while delivering these contiguous originals.
          replayThrough: async (index: number) => {
            expect(head()).toBe(index);
            return {
              result: { _tag: 'Success' as const, success: undefined },
              telemetry: emptyTelemetryBatch(),
            };
          },
        };
        const head = () => readAggregateMaterializationHead(db).aggregateIndex;
        // 1 — Only the membership has committed.
        const joined = yield* finalizeCommand({
          ...props,
          command: {
            ...address,
            id: 'cmd_join',
            kind: 'actor',
            origin: 'system',
            actorName: 'system',
            actorVersion: 2,
            commandName: 'addTeamMember',
            contractVersion: 1,
            aggregateIndex: 1,
            payload: '{"userId":"user_alice"}',
            outcome: null,
          },
        });
        expect(joined.outcome.result._tag).toBe('Success');
        const command = {
          ...address,
          id: 'cmd_interrupted',
          kind: 'actor',
          origin: 'direct',
          actorName: 'member',
          actorVersion: 2,
          claims: { identity: { userId: 'user_alice' }, claims: {} },
          commandName: 'sendMessage',
          contractVersion: 2,
          aggregateIndex: 2,
          payload: stagedPayloads.user_alice,
          outcome: null,
        } as const;
        const interrupted = yield* Effect.exit(
          finalizeCommand({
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
        expect(head()).toBe(1);
        expect(authorize).toHaveBeenCalledTimes(1);
        // 2 — Outage does not advance. A definitive denial advances with no writes.
        authorize.mockImplementationOnce(() => Effect.die('unavailable'));
        const outage = yield* Effect.exit(
          finalizeCommand({ ...props, command }),
        );
        expect(outage).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [
              { _tag: 'Fail', error: { code: 'session-access-unavailable' } },
            ],
          },
        });
        expect(head()).toBe(1);
        authorize.mockImplementationOnce(() =>
          Effect.fail(new ActorAccessDenied()),
        );
        const denied = yield* finalizeCommand({ ...props, command });
        expect(denied).toMatchObject({
          actorAccess: { _tag: 'ActorAccessDenied' },
          outcome: { result: { failure: { code: 'actor-access-denied' } } },
          operations: [],
        });
        expect(head()).toBe(2);
        expect(db.select().from(messages).all()).toEqual([]);

        // 3 — Repeat the unacknowledged input even though permission is now gone.
        const next = {
          ...command,
          id: 'cmd_committed',
          aggregateIndex: 3,
        } as const;
        const committed = yield* finalizeCommand({ ...props, command: next });
        expect(committed).toMatchObject({
          actorAccess: { _tag: 'Authorized' },
          outcome: { result: { _tag: 'Success' } },
          operations: [
            { resourceId: 'msg_alice' },
            { resourceId: 'mat_msg_alice-0' },
            { operationName: 'external' },
          ],
        });
        authorize.mockImplementation(() =>
          Effect.fail(new ActorAccessDenied()),
        );
        const recovered = yield* finalizeCommand({ ...props, command: next });
        expect(recovered).toEqual(committed);
        expect(head()).toBe(3);
        expect(db.select().from(messages).all()).toMatchObject([
          { id: 'msg_alice', senderUserId: 'user_alice' },
        ]);
        expect(
          db
            .select()
            .from(schema.aggregateVersionChainOutbox)
            .all()
            .map(row => row.aggregateIndex),
        ).toEqual([1, 2, 3]);

        // No AggregateChain subscribed to these injected inputs. Keep the
        // publications pending without starting a delivery during teardown.
        expect(yield* Effect.promise(() => storage.getAlarm())).not.toBeNull();
        yield* Effect.promise(() => storage.deleteAlarm());
        return [joined, denied, committed];
      }).pipe(Effect.provide(AggregateProjectionReposLive)),
    );
  });

  // 4 — Reconstruct the same Team in a fresh fixture database with the exact
  // retained operations. The recorded external operation must not run again.
  if (!repo.name) expect.fail('Expected a named Team Repo');
  if (!hasRestoreRepo(env)) expect.fail('Missing Team restoration namespace');
  const restored = env.TEAM_RESTORE_REPO.getByName(repo.name);
  await Effect.runPromise(readRpcEnvelope(await restored.awaitStartup()));
  await runInDurableObject(
    restored,
    async ({ db, key, schema, repoAlarms }, { storage }) => {
      expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(0);
      for (const retainedCommand of history) {
        const {
          operations: _operations,
          dispositionChainHash: _hash,
          ...row
        } = retainedCommand;
        const replay = await config.managedRuntime.runPromise(
          materializeCommandTx(db, {
            key,
            row,
            aggregateRelease: teamV2,
            mode: 'replay',
            retainedCommand,
            commitWithRecovery: repoAlarms.commitWithRecovery,
          }),
        );
        expect(replay).toEqual(retainedCommand);
      }
      expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(3);
      expect(db.select().from(messages).all()).toMatchObject([
        { id: 'msg_alice', senderUserId: 'user_alice', body: 'Hello Red' },
      ]);
      expect(
        db.select().from(teamV2.models.messageAttachment.drizzleSchema).all(),
      ).toMatchObject([
        {
          id: 'mat_msg_alice-0',
          messageId: 'msg_alice',
          originalAssetId: 'note.txt',
          status: 'pending',
        },
      ]);
      expect(db.select().from(schema.externalInvocations).all()).toEqual([]);
      await storage.deleteAlarm();
    },
  );
  expect(authorize).toHaveBeenCalledTimes(4);
  expect(authenticate).not.toHaveBeenCalled();
}, 30000);
