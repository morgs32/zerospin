import { expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  aggregateVersionRepoDbConfig,
  materializeCommandTx,
} from '@zerospin/system-worker/nativeAggregateSystem';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the production Aggregate replay preparation and shared Team fixtures. */
import { prepareAggregateReplayInputForRelease } from '../../../packages/system-worker/src/aggregateReplayAdapter/prepareAggregateReplayInputForRelease.ts';
import { prepareAggregateReplaySource } from '../../../packages/system-worker/src/aggregateReplayAdapter/prepareAggregateReplaySource.ts';
import {
  authenticate,
  authorize,
} from '../../../packages/system-worker/tests/aggregate-adapter-failures/replay/memberV1.ts';
import { replayProbeV1 } from '../../../packages/system-worker/tests/aggregate-adapter-failures/replay/replayProbeV1.ts';
import { teamV1 } from '../../../packages/system-worker/tests/aggregate-adapter-failures/replay/teamV1.ts';
import { teamV2 } from '../../../packages/system-worker/tests/aggregate-adapter-failures/replay/teamV2.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { teamV4 } from './aggregate-replay/teamV4.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'team-replay',
  aggregates: { team: { releases: { 1: teamV1, 2: teamV2, 4: teamV4 } } },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const runtime = Layer.effectContext(managedRuntime.contextEffect);
const teamStorage: IAnyModels = teamV4.models;
const openTeam = openHarnessDb(
  makeResourceDbConfig({
    models: teamStorage,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
);
const original = {
  id: 'cmd_replay',
  aggregateId: 'acc_replay',
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateIndex: 1,
  commandName: 'sendMessage',
  contractVersion: 2,
  origin: 'direct',
  actorName: 'member',
  actorVersion: 2,
  claims: { identity: { userId: 'alice', organizationId: 'staff' } },
  actorAccess: {
    _tag: 'Authorized',
    access: { role: 'writer', note: null, department: null },
  },
  outcome: { _tag: 'Success', success: null, finalizedAt: new Date(1_000) },
  payload:
    '{"organizationId":"staff","sender":"alice","senderUserId":"alice","submittedBy":"alice"}',
} as const;

it.effect.each(['local', 'pinned'] as const)(
  'upgrades Aggregate Actor identity before downgrading the payload (%s)',
  mode =>
    Effect.gen(function* () {
      authenticate.mockClear();
      authorize.mockClear();
      const db = yield* openTeam;
      const prepared =
        mode === 'pinned'
          ? yield* prepareAggregateReplayInputForRelease({
              command: original,
              release: teamV4,
              prepare: receivingIdentity =>
                Effect.suspend(() =>
                  prepareAggregateReplaySource(teamV2, {
                    command: original,
                    receivingContractVersion: 1,
                    receivingActorVersion: 4,
                    ...(receivingIdentity === undefined
                      ? {}
                      : { receivingIdentity }),
                  }),
                ),
            })
          : undefined;
      if (prepared) {
        expect(prepared.prepared._tag).toBe('Prepared');
        expect(prepared.receivingFacts?.identity).toEqual({
          accountId: 'alice',
          userId: 'alice',
          organizationId: 'staff',
        });
      }
      const evaluated = yield* materializeCommandTx(db, {
        key: {
          systemId: system.name,
          aggregateName: 'team',
          aggregateId: original.aggregateId,
          aggregateVersion: 4,
        },
        aggregateRelease: teamV4,
        commitWithRecovery: identity,
        row: original,
        mode: 'replay',
        retainedCommand: null,
        preparedReplayPayload: prepared?.prepared,
        preparedReceivingFacts: prepared?.receivingFacts,
      });
      expect(evaluated).toMatchObject({
        ...original,
        outcome: { _tag: 'Success', success: 'alice' },
        operations: [
          { resourceId: 'rpl_message_alice', operationName: 'create' },
        ],
      });
      expect(db.select().from(replayProbeV1.drizzleSchema).all()).toMatchObject(
        [{ id: 'rpl_message_alice', observation: 'alice' }],
      );
      expect(authenticate).not.toHaveBeenCalled();
      expect(authorize).not.toHaveBeenCalled();
    }).pipe(Effect.provide(runtime)),
);
