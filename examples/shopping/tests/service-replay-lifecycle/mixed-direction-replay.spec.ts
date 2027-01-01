import { expect, it } from '@effect/vitest';
import {
  prepareFactFields,
  receivingActorFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { materializeCommandTx } from '@zerospin/owner-release-worker/ServiceVersionRepo/materializeCommandTx';
import {
  prepareServiceReplaySource,
  type IPreparedServiceReplayInput,
} from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { assert, vi } from 'vitest';

import { mixedDirectionReplay } from './mixedDirectionReplay.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

it.effect.each(['pinned', 'local'] as const)(
  'upgrades the booking clerk identity before downgrading the reservation payload (%s)',
  placement =>
    Effect.gen(function* () {
      const {
        sourceRelease,
        receivingRelease,
        receivingActor,
        localSystem: system,
        observeDown,
        observeStation,
      } = mixedDirectionReplay();
      const reservationId = 'rsv_mixed_replay';
      const sourceIdentity = { selectionId: reservationId };
      const access = { station: 'private-station' };
      const payload = { reservationId, holdUntil: 60_000 };
      const row = {
        id: 'cmd_mixed_replay',
        serviceName: sourceRelease.name,
        serviceVersion: sourceRelease.version,
        serviceIndex: 1,
        origin: 'direct',
        actorName: 'bookingClerk',
        actorVersion: 1,
        claims: { identity: sourceIdentity },
        actorAccess: { _tag: 'Authorized', access },
        commandName: 'holdReservation',
        contractVersion: 2,
        payload: JSON.stringify(payload),
        outcome: {
          _tag: 'Success',
          success: null,
          finalizedAt: new Date(1000),
        },
      } as const;
      expect(sourceIdentity).not.toHaveProperty('bookingId');

      let preparedReplayInput: IPreparedServiceReplayInput | undefined;
      let preparedReceivingFacts:
        | Effect.Success<ReturnType<typeof receivingActorFacts>>
        | undefined;
      if (placement === 'pinned') {
        const request = {
          command: row,
          receivingActorVersion: receivingActor.version,
          receivingContractVersion: 1,
        };
        const original = prepareServiceReplaySource(sourceRelease, request);
        assert(
          original._tag === 'Success' &&
            original.value._tag === 'AwaitingReceivingIdentity',
        );
        expect(observeDown).not.toHaveBeenCalled();
        preparedReceivingFacts = Effect.runSync(
          receivingActorFacts({
            actor: receivingActor,
            fromVersion: row.actorVersion,
            original: original.value.actorClaims,
            originalAccess: access,
          }),
        );
        assert(preparedReceivingFacts.identity);
        const receivingIdentity = prepareFactFields(
          preparedReceivingFacts.identity,
        );
        expect(receivingIdentity).toEqual({
          selectionId: { value: reservationId },
          bookingId: { value: reservationId },
        });
        const adapted = prepareServiceReplaySource(sourceRelease, {
          ...request,
          receivingIdentity,
        });
        assert(adapted._tag === 'Success' && adapted.value._tag === 'Prepared');
        preparedReplayInput = adapted.value;
      }

      const models: IAnyModels = receivingRelease.models;
      const db = yield* openHarnessDb(
        makeResourceDbConfig({
          models,
          otherTables: serviceVersionRepoDbConfig.tables,
        }),
      );
      const { managedRuntime } = makeConfig({ system });
      yield* Effect.addFinalizer(() => managedRuntime.disposeEffect);
      const runtime = Layer.effectContext(managedRuntime.contextEffect);
      const evaluation = yield* materializeCommandTx(db, {
        commitWithRecovery: identity,
        row,
        serviceRelease: receivingRelease,
        key: {
          systemId: system.name,
          serviceName: receivingRelease.name,
          serviceVersion: receivingRelease.version,
        },
        mode: 'replay',
        retainedCommand: null,
        preparedReplayInput,
        preparedReceivingFacts,
      }).pipe(Effect.provide(runtime));
      expect(evaluation).toMatchObject({
        operations: [{ operationName: 'create', resourceId: reservationId }],
        outcome: row.outcome,
      });
      expect(observeDown).toHaveBeenCalledExactlyOnceWith({
        payload,
        identity: { selectionId: reservationId, bookingId: reservationId },
      });
      expect(observeStation).toHaveBeenCalledExactlyOnceWith(access.station);
    }),
);
