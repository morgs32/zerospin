import { describe, expect, it } from '@effect/vitest';
import { buildCommandContinuation } from '@zerospin/core/contracts/buildCommandContinuation';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { accountV1 } from '../../../packages/system-worker/tests/chain-command-delivery/accountV1.ts';
import { dispatcherV1 } from '../../../packages/system-worker/tests/chain-command-delivery/dispatcherV1.ts';
import { system } from '../../../packages/system-worker/tests/chain-command-delivery/system.ts';

describe('Portable command operations', () => {
  const registered = makeSystemSpec({ system });

  it('retains the same keyed command and extension declarations across both portable specs', () => {
    const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
      JSON.parse(JSON.stringify(registered)),
    );
    const aggregate = Schema.decodeUnknownSync(ReleaseSpecSchema)(
      makeReleaseSpec(accountV1),
    );
    const service = Schema.decodeUnknownSync(ReleaseSpecSchema)(
      makeReleaseSpec(dispatcherV1),
    );
    if (!('service' in service)) expect.fail('Expected a Service release');
    const account = spec.aggregates.account!;
    const dispatcher = spec.services.dispatcher!;
    const aggregateOperations =
      account.contractVersions.dispatchWithContinuation![1]!.commandOperations;
    const serviceOperations =
      dispatcher.contractVersions.dispatchWithContinuation![1]!
        .commandOperations;
    expect(aggregateOperations).toHaveProperty('reserve');
    expect(aggregateOperations).toEqual(
      aggregate.contracts.dispatchWithContinuation![1]!.commandOperations,
    );
    expect(serviceOperations).toHaveProperty('reserve');
    expect(serviceOperations).toEqual(
      service.contracts.dispatchWithContinuation![1]!.commandOperations,
    );
    expect(dispatcher.releases[1]!.extensions).toEqual(
      service.service.extensions,
    );
    expect(
      dispatcher.releases[1]!.extensions?.dispatchWithContinuation
        ?.commandOperations,
    ).toMatchObject({
      reserveWithOffset: {
        operationName: 'command',
        destinationName: 'reservations',
        destinationVersion: 2,
        contractName: 'confirmReservation',
        contractVersion: 1,
        continuation: {
          commandName: 'completeExtendedReservation',
          version: 1,
        },
      },
    });
    expect(account.releases[2]!.contracts).not.toHaveProperty(
      'dispatchWithContinuation',
    );
  });

  it('rejects a registered operation without the exact trusted release grant', () => {
    const spec = structuredClone(registered);
    Schema.decodeUnknownSync(SystemSpecSchema)(spec);
    const grants = spec.services.reservations!.releases[2]!.trustedContracts;
    expect(Reflect.deleteProperty(grants, 'confirmReservation')).toBe(true);
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      'exact trusted destination contract',
    );
  });
});

describe('Dispatcher continuation declarations', () => {
  for (const declaration of [
    { commandName: 'dispatchWork', operationKey: 'reserve' },
    { commandName: 'dispatchWithContinuation', operationKey: 'receiveCommand' },
    {
      commandName: 'dispatchWithContinuation',
      operationKey: 'reserve',
      extension: true,
    },
  ] as const) {
    const { commandName, operationKey } = declaration;
    const source = 'extension' in declaration ? 'extension' : 'contract';
    it.effect(
      `rejects a forged ${source} declaration ${commandName}.${operationKey}`,
      () =>
        Effect.gen(function* () {
          const recorded = {
            type: 'service',
            command: {
              serviceName: 'reservations',
              serviceVersion: 2,
              commandName: 'confirmReservation',
              contractVersion: 1,
              payload: JSON.stringify({
                reservationId: 'rsv_forged',
                expiresAt: 10,
              }),
            },
            continuation: {
              ownerVersion: 1,
              declaration: {
                commandName: 'dispatchWithContinuation',
                operationKey: 'reserve',
              },
            },
          } as const;
          const outcome = { _tag: 'AdmissionRefused' } as const;
          const valid = yield* buildCommandContinuation(dispatcherV1, {
            recorded,
            outcome,
          });
          expect(valid).toMatchObject({
            commandName: 'completeReservation',
            contractVersion: 1,
          });
          const refused = yield* Effect.exit(
            buildCommandContinuation(dispatcherV1, {
              recorded: {
                ...recorded,
                continuation: { ...recorded.continuation, declaration },
              },
              outcome,
            }),
          );
          expect(Exit.findError(refused)).toMatchObject({
            success: { code: 'command-continuation-unregistered' },
          });
        }),
    );
  }

  it.effect('rejects a caller-supplied continuation payload', () =>
    Effect.gen(function* () {
      const { reserve } =
        dispatcherV1.contracts.dispatchWithContinuation.operations;
      const payload = { reservationId: 'rsv_missing', expiresAt: 1 } as const;
      expect((yield* reserve.make({ payload })).payload).toEqual(payload);
      const invalid = Reflect.apply(reserve.make, undefined, [
        { payload, continuationPayload: {} },
      ]);
      const refused = yield* Effect.exit(invalid);
      expect(Exit.findError(refused)).toMatchObject({
        success: { code: 'contract-program-operation-invalid' },
      });
    }),
  );
});
