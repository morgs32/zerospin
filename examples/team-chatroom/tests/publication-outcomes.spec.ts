import { describe, expect, it } from '@effect/vitest';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { env } from 'cloudflare:workers';
import { Effect, Exit } from 'effect';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Check SystemRepo readiness at its Chain and VersionRepo RPC boundaries. */
import { encodeSelectionPayload } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import {
  verifyAggregateSelection,
  verifyServiceSelection,
} from '../../../packages/system-worker/src/SystemRepo/initialize/verifySelectionOutcomes.ts';
import { system } from '../src/zerospin/system.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { profileSpec } from './selectionFixtures.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const team = {
  systemId: 'chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'red',
};
const users = { systemId: 'chatroom', serviceName: 'users', serviceVersion: 1 };
const organization = {
  systemId: 'chatroom',
  aggregateName: 'organization',
  aggregateVersion: 1,
  aggregateId: 'acme',
};
const changes = { upserted: [], deleted: [] };
const success: ICommandOutcome = {
  result: { _tag: 'Success', success: null },
  finalizedAt: new Date(0),
};
const failure = {
  result: {
    _tag: 'Failure',
    failure: {
      _tag: 'ZerospinError',
      code: 'import-failed',
      message: 'Import failed',
      status: null,
      extra: null,
    },
  },
  finalizedAt: new Date(0),
} satisfies ICommandOutcome;
const initial = { sourceIndex: 0, destinationIndex: 2, id: 'cmd_initial' };
const delta = { sourceIndex: 40, destinationIndex: 5, id: 'cmd_delta' };
const later = { sourceIndex: 42, destinationIndex: 8, id: 'cmd_later' };

function reply(value: unknown, error?: string) {
  return {
    result: error
      ? { _tag: 'Failure', failure: { ...failure.result.failure, code: error } }
      : { _tag: 'Success', success: value },
    telemetry: { logs: [], spans: [], links: [] },
  };
}

const serviceEvidence = Effect.gen(function* () {
  const binding = getAggregateSelectionSubscriptions(
    makeSystemSpec({ system }),
    team,
  ).find(row => row.serviceName === 'users');
  if (!binding) throw new Error('Missing Team invitation subscription');
  const evaluations = [
    {
      ...initial,
      outcome: success,
      payload: yield* encodeSelectionPayload(binding, {
        _tag: 'Initial',
        sourceIndex: 0,
        changes,
      }),
    },
    {
      ...delta,
      outcome: success,
      payload: yield* encodeSelectionPayload(binding, {
        _tag: 'Delta',
        sourceIndex: 40,
        previousSourceIndex: 0,
        changes,
      }),
    },
    {
      ...later,
      outcome: success,
      payload: yield* encodeSelectionPayload(binding, {
        _tag: 'Delta',
        sourceIndex: 42,
        previousSourceIndex: 40,
        changes,
      }),
    },
  ].map(({ destinationIndex, ...command }) => ({
    ...command,
    serviceIndex: destinationIndex,
    serviceName: 'users',
    serviceVersion: 1,
    kind: 'actor',
    origin: 'selection',
    actorName: 'system',
    actorVersion: 1,
    contractVersion: 1,
    commandName: 'importSelection_teamInvitations',
    dispositionChainHash: '0'.repeat(64),
    operations: [],
  }));
  const awaitEvaluatedCommand = vi.fn(
    async ({ serviceIndex }: { serviceIndex: number }) =>
      reply(evaluations.find(row => row.serviceIndex === serviceIndex)),
  );
  const getAggregateSelectionAssignments = vi.fn(
    async ({ through }: { through: number }) =>
      reply([initial, delta, later].filter(row => row.sourceIndex <= through)),
  );
  const serviceRepo = vi.fn(() => ({ awaitEvaluatedCommand }));
  Object.assign(env, {
    SERVICE_CHAIN: {
      getByName: () => ({ getAggregateSelectionAssignments }),
    },
    SERVICE_VERSION_REPO: {
      getByName: serviceRepo,
    },
  });

  return {
    binding,
    evaluations,
    awaitEvaluatedCommand,
    getAggregateSelectionAssignments,
    serviceRepo,
  };
});

describe('SystemRepo selection outcomes', () => {
  it.effect(
    'refuses an earlier failure even after a later success and checks only the captured prefix',
    () =>
      Effect.gen(function* () {
        const {
          binding,
          evaluations,
          awaitEvaluatedCommand,
          getAggregateSelectionAssignments,
          serviceRepo,
        } = yield* serviceEvidence;
        const earlier = evaluations[1];
        if (!earlier) throw new Error('Missing evaluation');
        earlier.outcome = failure;
        yield* verifyAggregateSelection({ binding, through: 0 });
        expect(getAggregateSelectionAssignments).toHaveBeenCalledWith({
          source: team,
          binding,
          through: 0,
        });
        expect(serviceRepo).toHaveBeenCalledWith('svr_chatroom/users/1');
        expect(awaitEvaluatedCommand.mock.calls).toEqual([
          [{ serviceIndex: 2 }],
        ]);
        const result = yield* Effect.exit(
          verifyAggregateSelection({ binding, through: 42 }),
        );
        expect(Exit.findErrorOption(result)).toMatchObject({
          value: { code: 'selection-outcome-failed' },
        });
      }),
  );

  it.effect(
    'requires a complete, ordered prefix and the exact Service evaluation for every assignment',
    () =>
      Effect.gen(function* () {
        const {
          binding,
          evaluations,
          getAggregateSelectionAssignments,
          awaitEvaluatedCommand,
        } = yield* serviceEvidence;
        const request = { binding, through: 42 };
        yield* verifyAggregateSelection(request);
        expect(awaitEvaluatedCommand.mock.calls).toEqual([
          [{ serviceIndex: 2 }],
          [{ serviceIndex: 5 }],
          [{ serviceIndex: 8 }],
        ]);
        for (const { name, rows } of [
          { name: 'no assignments', rows: [] },
          { name: 'missing snapshot', rows: [delta, later] },
          { name: 'missing sparse delta', rows: [initial, later] },
          { name: 'missing final delta', rows: [initial, delta] },
        ]) {
          getAggregateSelectionAssignments.mockResolvedValueOnce(reply(rows));
          const result = yield* Effect.exit(verifyAggregateSelection(request));
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code: 'selection-outcome-missing' },
          });
        }
        for (const { name, rows } of [
          {
            name: 'non-positive destination',
            rows: [{ ...initial, destinationIndex: 0 }, delta],
          },
          {
            name: 'repeated destination',
            rows: [initial, { ...delta, destinationIndex: 2 }],
          },
          { name: 'delta beyond capture', rows: [initial, delta, later] },
        ]) {
          getAggregateSelectionAssignments.mockResolvedValueOnce(reply(rows));
          const result = yield* Effect.exit(
            verifyAggregateSelection({ binding, through: 40 }),
          );
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code: 'selection-outcome-mismatch' },
          });
        }
        const input = { _tag: 'Initial', sourceIndex: 0, changes } as const;
        for (const [name, patch] of [
          ['Service', { serviceName: 'search' }],
          ['release', { serviceVersion: 2 }],
          ['destination index', { serviceIndex: 3 }],
          ['command id', { id: 'cmd_other' }],
          ['source position', { sourceIndex: 1 }],
          ['namespace', { commandName: 'importSelection_other' }],
          ['origin', { origin: 'recorded' }],
          ['contract', { contractVersion: 2 }],
          ['actor', { actorName: 'admin' }],
          [
            'binding',
            {
              payload: yield* encodeSelectionPayload(
                { ...binding, aggregateId: 'blue' },
                input,
              ),
            },
          ],
          [
            'payload source position',
            {
              payload: yield* encodeSelectionPayload(binding, {
                ...input,
                sourceIndex: 1,
              }),
            },
          ],
        ] as const) {
          awaitEvaluatedCommand.mockResolvedValueOnce(
            reply({ ...evaluations[0], ...patch }),
          );
          const result = yield* Effect.exit(verifyAggregateSelection(request));
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code: 'selection-outcome-mismatch' },
          });
        }
      }),
  );

  it.effect(
    'checks an initial snapshot above the captured bound on the exact Organization release',
    () =>
      Effect.gen(function* () {
        const [binding] = getServiceSelectionSubscriptions(
          profileSpec,
          organization,
        );
        if (!binding) {
          throw new Error('Missing Organization profiles subscription');
        }
        const request = { binding, through: 42 };
        const assignment = { ...initial, sourceIndex: 43 };
        const evaluated = {
          kind: 'actor',
          origin: 'selection',
          actorName: 'system',
          actorVersion: 1,
          id: initial.id,
          aggregateIndex: 2,
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
          sourceIndex: 43,
          contractVersion: 1,
          commandName: 'importSelection_members',
          outcome: success,
          operations: [],
          dispositionChainHash: '0'.repeat(64),
          payload: yield* encodeSelectionPayload(binding, {
            _tag: 'Initial',
            sourceIndex: 43,
            changes,
          }),
        };
        const getServiceSelectionAssignments = vi.fn(async () =>
          reply([assignment]),
        );
        const awaitEvaluatedCommand = vi.fn(async () => reply(evaluated));
        const getByName = vi.fn(() => ({ awaitEvaluatedCommand }));
        Object.assign(env, {
          AGGREGATE_CHAIN: {
            getByName: () => ({ getServiceSelectionAssignments }),
          },
          AGGREGATE_VERSION_REPO: { getByName },
        });
        yield* verifyServiceSelection(request);
        expect(getServiceSelectionAssignments).toHaveBeenCalledWith({
          ...request,
          source: users,
        });
        expect(getByName).toHaveBeenCalledWith(
          'avr_chatroom/acme/organization/1',
        );
        expect(awaitEvaluatedCommand).toHaveBeenCalledWith({
          aggregateIndex: 2,
        });
        for (const { name, patch, code = 'selection-outcome-mismatch' } of [
          { name: 'Organization', patch: { aggregateId: 'beacon' } },
          { name: 'Aggregate', patch: { aggregateName: 'team' } },
          { name: 'release', patch: { aggregateVersion: 2 } },
          { name: 'destination index', patch: { aggregateIndex: 3 } },
          {
            name: 'missing outcome',
            patch: { outcome: null },
            code: 'selection-outcome-missing',
          },
          {
            name: 'failed initial',
            patch: { outcome: failure },
            code: 'selection-outcome-failed',
          },
        ]) {
          awaitEvaluatedCommand.mockResolvedValueOnce(
            reply({ ...evaluated, ...patch }),
          );
          const result = yield* Effect.exit(verifyServiceSelection(request));
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code },
          });
        }
        for (const [error, code] of [
          ['aggregate-committed-result-missing', 'selection-outcome-missing'],
          ['aggregate-command-identity-mismatch', 'selection-outcome-mismatch'],
          ['release-unavailable', 'release-unavailable'],
        ]) {
          awaitEvaluatedCommand.mockResolvedValueOnce(reply(undefined, error));
          const result = yield* Effect.exit(verifyServiceSelection(request));
          expect(Exit.findErrorOption(result), error).toMatchObject({
            value: { code },
          });
        }
      }),
  );
});
