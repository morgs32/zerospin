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

import { encodeSelectionPayload } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
/* oxlint-disable eslint/no-restricted-imports -- Check SystemRepo readiness at its Chain and VersionRepo RPC boundaries. */
import type { IEvaluatedServiceCommand } from '../../../packages/system-worker/src/ServiceVersionChain/evaluatedServiceCommand.ts';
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
  _tag: 'Success',
  success: null,
  finalizedAt: new Date(0),
};
const failure = {
  _tag: 'Failure',
  failure: {
    _tag: 'ZerospinError',
    code: 'import-failed',
    message: 'Import failed',
    status: null,
    extra: null,
  },
  finalizedAt: new Date(0),
} satisfies ICommandOutcome;
const initial = {
  sourceIndex: 0,
  destinationIndex: 2,
  id: 'cmd_initial',
} as const;
const delta = {
  sourceIndex: 40,
  destinationIndex: 5,
  id: 'cmd_delta',
} as const;
const later = {
  sourceIndex: 42,
  destinationIndex: 8,
  id: 'cmd_later',
} as const;

function reply(value: unknown, error?: string) {
  return {
    result: error
      ? { _tag: 'Failure', failure: { ...failure.failure, code: error } }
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
  const evaluations: IEvaluatedServiceCommand[] = [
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
  const executeCommandsThrough = vi.fn(async () => reply(undefined));
  const catchupCommands = vi.fn(async () => reply(undefined));
  const readEvaluatedCommand = vi.fn(
    async ({ serviceIndex }: { serviceIndex: number }) =>
      reply(evaluations.find(row => row.serviceIndex === serviceIndex)),
  );
  const getAggregateSelectionAssignments = vi.fn(
    async ({ through }: { through: number }) =>
      reply([initial, delta, later].filter(row => row.sourceIndex <= through)),
  );
  const serviceRepo = vi.fn(() => ({ catchupCommands, readEvaluatedCommand }));
  Object.assign(env, {
    SERVICE_CHAIN: {
      getByName: () => ({
        getAggregateSelectionAssignments,
        executeCommandsThrough,
      }),
    },
    SERVICE_VERSION_REPO: {
      getByName: serviceRepo,
    },
  });

  return {
    binding,
    evaluations,
    executeCommandsThrough,
    catchupCommands,
    readEvaluatedCommand,
    getAggregateSelectionAssignments,
    serviceRepo,
  };
});

const aggregateEvidence = Effect.gen(function* () {
  const [binding] = getServiceSelectionSubscriptions(profileSpec, organization);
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
  const getServiceSelectionAssignments = vi.fn(async () => reply([assignment]));
  const executeCommandsThrough = vi.fn(async () => reply(undefined));
  const catchupCommands = vi.fn(async () => reply(undefined));
  const readEvaluatedCommand = vi.fn(async () => reply(evaluated));
  const getByName = vi.fn(() => ({ catchupCommands, readEvaluatedCommand }));
  Object.assign(env, {
    AGGREGATE_CHAIN: {
      getByName: () => ({
        getServiceSelectionAssignments,
        executeCommandsThrough,
      }),
    },
    AGGREGATE_VERSION_REPO: { getByName },
  });
  return {
    request,
    evaluated,
    getServiceSelectionAssignments,
    executeCommandsThrough,
    catchupCommands,
    readEvaluatedCommand,
    getByName,
  };
});

describe('SystemRepo selection outcomes', () => {
  it.effect.each([
    { through: 0, serviceVersion: 1, indices: [2] },
    { through: 42, serviceVersion: 1, indices: [2, 5, 8] },
    { through: 42, serviceVersion: 2, indices: [2, 5, 8] },
  ])(
    'checks the original assignments on Users v$serviceVersion through $through',
    ({ through, serviceVersion, indices }) =>
      Effect.gen(function* () {
        const {
          binding,
          executeCommandsThrough,
          catchupCommands,
          readEvaluatedCommand,
          getAggregateSelectionAssignments,
          serviceRepo,
        } = yield* serviceEvidence;
        yield* verifyAggregateSelection({ binding, through, serviceVersion });
        expect(getAggregateSelectionAssignments).toHaveBeenCalledWith({
          source: team,
          binding,
          through,
        });
        expect(serviceRepo).toHaveBeenCalledWith(
          'svr_chatroom/users/' + serviceVersion,
        );
        expect(executeCommandsThrough.mock.calls).toEqual(
          indices.map(index => [index]),
        );
        expect(catchupCommands.mock.calls).toEqual(
          indices.map(index => [index]),
        );
        expect(readEvaluatedCommand.mock.calls).toEqual(
          indices.map(serviceIndex => [{ serviceIndex }]),
        );
      }),
  );

  it.effect('refuses a failed Users delta even after a later success', () =>
    Effect.gen(function* () {
      const { binding, evaluations } = yield* serviceEvidence;
      evaluations[1] = { ...evaluations[1]!, outcome: failure };
      const result = yield* Effect.exit(
        verifyAggregateSelection({ binding, through: 42, serviceVersion: 2 }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'selection-outcome-failed' },
      });
    }),
  );

  it.effect.each([
    { name: 'no assignments', rows: [] },
    { name: 'missing snapshot', rows: [delta, later] },
    { name: 'missing sparse delta', rows: [initial, later] },
    { name: 'missing final delta', rows: [initial, delta] },
  ])('refuses an incomplete Users prefix with $name', ({ rows }) =>
    Effect.gen(function* () {
      const { binding, getAggregateSelectionAssignments } =
        yield* serviceEvidence;
      getAggregateSelectionAssignments.mockResolvedValueOnce(reply(rows));
      const result = yield* Effect.exit(
        verifyAggregateSelection({ binding, through: 42 }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'selection-outcome-missing' },
      });
    }),
  );

  it.effect.each([
    {
      name: 'non-positive destination',
      rows: [{ ...initial, destinationIndex: 0 }, delta],
    },
    {
      name: 'repeated destination',
      rows: [initial, { ...delta, destinationIndex: 2 }],
    },
    { name: 'delta beyond capture', rows: [initial, delta, later] },
  ])('refuses a Users assignment with a $name', ({ rows }) =>
    Effect.gen(function* () {
      const { binding, getAggregateSelectionAssignments } =
        yield* serviceEvidence;
      getAggregateSelectionAssignments.mockResolvedValueOnce(reply(rows));
      const result = yield* Effect.exit(
        verifyAggregateSelection({ binding, through: 40 }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'selection-outcome-mismatch' },
      });
    }),
  );

  it.effect.each([
    { name: 'Service', patch: { serviceName: 'search' } },
    { name: 'release', patch: { serviceVersion: 2 } },
    { name: 'destination index', patch: { serviceIndex: 3 } },
    { name: 'command ID', patch: { id: 'cmd_other' } },
    { name: 'command kind', patch: { kind: 'agent' } },
    { name: 'source position', patch: { sourceIndex: 1 } },
    { name: 'namespace', patch: { commandName: 'importSelection_other' } },
    { name: 'origin', patch: { origin: 'recorded' } },
    { name: 'contract', patch: { contractVersion: 2 } },
    { name: 'Actor', patch: { actorName: 'admin' } },
  ])('refuses a Users evaluation with a different $name', ({ patch }) =>
    Effect.gen(function* () {
      const { binding, evaluations, readEvaluatedCommand } =
        yield* serviceEvidence;
      readEvaluatedCommand.mockResolvedValueOnce(
        reply({ ...evaluations[0], ...patch }),
      );
      const result = yield* Effect.exit(
        verifyAggregateSelection({ binding, through: 0 }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'selection-outcome-mismatch' },
      });
    }),
  );

  it.effect.each([
    { name: 'binding', aggregateId: 'blue', sourceIndex: 0 },
    { name: 'source position', aggregateId: 'red', sourceIndex: 1 },
  ])(
    'refuses a retained payload with a different $name',
    ({ aggregateId, sourceIndex }) =>
      Effect.gen(function* () {
        const { binding, evaluations, readEvaluatedCommand } =
          yield* serviceEvidence;
        const payload = yield* encodeSelectionPayload(
          { ...binding, aggregateId },
          {
            _tag: 'Initial',
            sourceIndex,
            changes,
          },
        );
        readEvaluatedCommand.mockResolvedValueOnce(
          reply({ ...evaluations[0], payload }),
        );
        const result = yield* Effect.exit(
          verifyAggregateSelection({ binding, through: 0 }),
        );
        expect(Exit.findErrorOption(result)).toMatchObject({
          value: { code: 'selection-outcome-mismatch' },
        });
      }),
  );

  it.effect(
    'checks an initial snapshot above the captured bound on the exact Organization release',
    () =>
      Effect.gen(function* () {
        const {
          request,
          getServiceSelectionAssignments,
          getByName,
          executeCommandsThrough,
          catchupCommands,
          readEvaluatedCommand,
        } = yield* aggregateEvidence;
        yield* verifyServiceSelection(request);
        expect(getServiceSelectionAssignments).toHaveBeenCalledWith({
          ...request,
          source: users,
        });
        expect(getByName).toHaveBeenCalledWith(
          'avr_chatroom/acme/organization/1',
        );
        expect(executeCommandsThrough).toHaveBeenCalledWith(2);
        expect(catchupCommands).toHaveBeenCalledWith(2);
        expect(readEvaluatedCommand).toHaveBeenCalledWith({
          aggregateIndex: 2,
        });
      }),
  );

  it.effect.each([
    { name: 'another Organization', patch: { aggregateId: 'beacon' } },
    { name: 'another Aggregate', patch: { aggregateName: 'team' } },
    { name: 'another release', patch: { aggregateVersion: 2 } },
    { name: 'another destination index', patch: { aggregateIndex: 3 } },
    {
      name: 'a missing outcome',
      patch: { outcome: null },
      code: 'selection-outcome-missing',
    },
    {
      name: 'a failed initial input',
      patch: { outcome: failure },
      code: 'selection-outcome-failed',
    },
  ])(
    'refuses Organization evidence for $name',
    ({ patch, code = 'selection-outcome-mismatch' }) =>
      Effect.gen(function* () {
        const { request, evaluated, readEvaluatedCommand } =
          yield* aggregateEvidence;
        readEvaluatedCommand.mockResolvedValueOnce(
          reply({ ...evaluated, ...patch }),
        );
        const result = yield* Effect.exit(verifyServiceSelection(request));
        expect(Exit.findErrorOption(result)).toMatchObject({ value: { code } });
      }),
  );

  it.effect.each([
    {
      error: 'aggregate-committed-result-missing',
      code: 'selection-outcome-missing',
    },
    {
      error: 'aggregate-command-identity-mismatch',
      code: 'selection-outcome-mismatch',
    },
    { error: 'release-unavailable', code: 'release-unavailable' },
  ])('reports $code when the Organization returns $error', ({ error, code }) =>
    Effect.gen(function* () {
      const { request, readEvaluatedCommand } = yield* aggregateEvidence;
      readEvaluatedCommand.mockResolvedValueOnce(reply(undefined, error));
      const result = yield* Effect.exit(verifyServiceSelection(request));
      expect(Exit.findErrorOption(result)).toMatchObject({ value: { code } });
    }),
  );

  it.effect(
    'preserves a disconnect while awaiting the Organization outcome',
    () =>
      Effect.gen(function* () {
        const { request, readEvaluatedCommand } = yield* aggregateEvidence;
        const disconnect = new Error('Organization disconnected');
        readEvaluatedCommand.mockRejectedValueOnce(disconnect);
        const result = yield* Effect.exit(verifyServiceSelection(request));
        expect(Exit.findDefect(result)).toMatchObject({ success: disconnect });
      }),
  );
});
