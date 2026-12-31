import type { IDb } from '@zerospin/core/drizzle/types';
import type { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { env } from 'cloudflare:workers';
import { Effect, Layer } from 'effect';
import { identity } from 'effect/Function';
import { assert } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Connect the real Chain outbox and ServiceVersionRepo transactions in one test process. */
import { materializeCommandTx } from '../../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { readEvaluatedCommand } from '../../../../packages/owner-release-worker/src/ServiceVersionRepo/readEvaluatedCommand.ts';
import { ServiceChains } from '../../../../packages/system-worker/src/repoServices/ServiceChains.ts';
import { ServiceVersionChains } from '../../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { readPendingServiceCommand } from '../../../../packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts';
import { readServiceCommandOccurrence } from '../../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { recordOriginalCommandOutcomeTx } from '../../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import type { serviceChainDbConfig } from '../../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import type { IEvaluatedServiceCommand } from '../../../../packages/system-worker/src/ServiceVersionChain/evaluatedServiceCommand.ts';
/* oxlint-enable eslint/no-restricted-imports */

export function selectionExecution(props: {
  db: IDb<typeof serviceChainDbConfig>;
  repo: Parameters<typeof materializeCommandTx>[0];
  key: { systemId: string; serviceName: string };
  serviceRelease: Parameters<typeof materializeCommandTx>[1]['serviceRelease'];
  managedRuntime: ReturnType<typeof makeConfig>['managedRuntime'];
  beforeApply?: (serviceIndex: number) => Effect.Effect<void>;
  afterApply?: Effect.Effect<void, unknown>;
}) {
  const {
    db,
    repo,
    key,
    serviceRelease,
    managedRuntime,
    afterApply,
    beforeApply,
  } = props;
  const applied: IEvaluatedServiceCommand[] = [];
  const releaseKey = { ...key, serviceVersion: serviceRelease.version };
  // Each evaluation remains in the actual SQLite publication outbox for retry.
  const noHistory = { getRepo: () => Effect.die('Unexpected history lookup') };
  Object.assign(env, {
    SERVICE_VERSION_REPO: {
      getByName: () => ({
        readEvaluatedCommand: async (
          input: Pick<
            Parameters<typeof readEvaluatedCommand>[0],
            'command' | 'serviceIndex'
          >,
        ) => ({
          result: {
            _tag: 'Success',
            success: await Effect.runPromise(
              readEvaluatedCommand({
                db: repo,
                key: releaseKey,
                ...input,
              }).pipe(
                Effect.provideService(ServiceChains, noHistory),
                Effect.provideService(ServiceVersionChains, noHistory),
              ),
            ),
          },
          telemetry: { logs: [], spans: [], links: [] },
        }),
      }),
    },
  });
  const executeCommandOutbox = {
    drain: (through?: number) =>
      Effect.gen(function* () {
        const pending = readPendingServiceCommand(db, through);
        assert.isDefined(pending);
        const row = readServiceCommandOccurrence(pending, key);
        if (beforeApply) yield* beforeApply(row.serviceIndex);
        const evaluated = yield* materializeCommandTx(repo, {
          row,
          key: releaseKey,
          mode: 'original',
          commitWithRecovery: identity,
          serviceRelease,
        });
        assert.isDefined(evaluated);
        recordOriginalCommandOutcomeTx(
          db,
          [row.serviceIndex],
          [evaluated],
          key,
        );
        applied.push(evaluated);
        if (afterApply) yield* afterApply;
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
        Effect.orDie,
      ),
  };
  return { executeCommandOutbox, applied };
}
