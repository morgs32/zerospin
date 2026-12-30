import { describe, expect, it } from '@effect/vitest';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { env } from 'cloudflare:workers';
import { Effect, Exit } from 'effect';
import { identity } from 'effect/Function';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Check selection application and readiness at Chain and VersionRepo RPC boundaries. */
import { encodeSelectionPayload } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { applyAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/applyAggregateSelection.ts';
import { readPendingServiceCommand } from '../../../packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { recordOriginalCommandOutcomeTx } from '../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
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

const registered = makeSystemSpec({ system });
const invitations = getAggregateSelectionSubscriptions(registered, team).find(
  row => row.serviceName === 'users',
)!;

const serviceEvidence = Effect.gen(function* () {
  const binding = invitations;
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
    kind: 'system',
    origin: 'selection',
    contractVersion: 1,
    commandName: 'importSelection_invitationPublisher',
    dispositionChainHash: '0'.repeat(64),
    operations: [],
  }));
  const evaluation = async ({ serviceIndex }: { serviceIndex: number }) =>
    reply(evaluations.find(row => row.serviceIndex === serviceIndex));
  const executeCommand = vi.fn(evaluation);
  const catchupCommands = vi.fn(async () => reply(undefined));
  const readEvaluatedCommand = vi.fn(evaluation);
  const getAggregateSelectionAssignments = vi.fn(
    async ({ through }: { through: number }) =>
      reply([initial, delta, later].filter(row => row.sourceIndex <= through)),
  );
  const serviceRepo = vi.fn(() => ({ catchupCommands, readEvaluatedCommand }));
  Object.assign(env, {
    SERVICE_CHAIN: {
      getByName: () => ({
        getAggregateSelectionAssignments,
        executeCommand,
      }),
    },
    SERVICE_VERSION_REPO: {
      getByName: serviceRepo,
    },
  });

  return {
    binding,
    evaluations,
    executeCommand,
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
    kind: 'system',
    origin: 'selection',
    id: initial.id,
    aggregateIndex: 2,
    aggregateName: 'organization',
    aggregateVersion: 1,
    aggregateId: 'acme',
    sourceIndex: 43,
    contractVersion: 1,
    commandName: 'importSelection_memberProfilePublisher',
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

const localHistory = {
  getRepo: () => Effect.die('Unexpected compacted history'),
};

const openApplication = Effect.fn('openApplication')(function* (
  outcome: ICommandOutcome,
) {
  const evaluations: IEvaluatedServiceCommand[] = [];
  const readEvaluatedCommand = vi.fn(async () => reply(evaluations[0]));
  const serviceRepo = vi.fn(() => ({ readEvaluatedCommand }));
  Object.assign(env, { SERVICE_VERSION_REPO: { getByName: serviceRepo } });
  const db = yield* openHarnessDb(serviceChainDbConfig);
  const key = { systemId: 'chatroom', serviceName: 'users' };
  const input = { _tag: 'Initial', sourceIndex: 0, changes } as const;
  const request = {
    db,
    key,
    registered,
    commitWithRecovery: identity,
    delivery: { source: team, binding: invitations, input },
    executeCommandOutbox: {
      drain: (through?: number) =>
        Effect.sync(() => {
          const pending = readPendingServiceCommand(db, through)!;
          const command = readServiceCommandOccurrence(pending, key);
          const evaluated = {
            ...command,
            outcome,
            dispositionChainHash: '0'.repeat(64),
            operations: [],
          };
          recordOriginalCommandOutcomeTx(
            db,
            [command.serviceIndex],
            [evaluated],
            key,
          );
          evaluations.push(evaluated);
        }),
    },
  };
  return { request, evaluations, readEvaluatedCommand, serviceRepo };
});

describe('ServiceChain selection application', () => {
  it.effect(
    'waits for the exact Users evaluation and recovers the assignment on retry',
    () =>
      Effect.gen(function* () {
        const { request, evaluations, readEvaluatedCommand, serviceRepo } =
          yield* openApplication(success);
        readEvaluatedCommand.mockResolvedValueOnce(
          reply(undefined, 'service-committed-result-missing'),
        );
        const missing = yield* Effect.exit(applyAggregateSelection(request));
        expect(Exit.findErrorOption(missing)).toMatchObject({
          value: { code: 'selection-outcome-missing' },
        });
        expect(yield* applyAggregateSelection(request)).toEqual({
          binding: invitations,
          sourceIndex: 0,
          destinationIndex: 1,
          id: evaluations[0]!.id,
          applied: true,
        });
        expect(serviceRepo).toHaveBeenCalledWith('svr_chatroom/users/1');
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory)),
  );

  it.effect.each([
    {
      name: 'failed apply',
      outcome: failure,
      patch: {},
      code: 'selection-outcome-failed',
    },
    { name: 'different release', patch: { serviceVersion: 2 } },
    { name: 'different subscription position', patch: { sourceIndex: 1 } },
    { name: 'different command', patch: { id: 'cmd_other' } },
    { name: 'different input', patch: { payload: '{}' } },
  ])(
    'refuses an acknowledgement for a $name',
    ({ outcome = success, patch, code = 'selection-outcome-mismatch' }) =>
      Effect.gen(function* () {
        const { request, evaluations, readEvaluatedCommand } =
          yield* openApplication(outcome);
        readEvaluatedCommand.mockImplementationOnce(async () =>
          reply({ ...evaluations[0], ...patch }),
        );
        const result = yield* Effect.exit(applyAggregateSelection(request));
        expect(Exit.findErrorOption(result)).toMatchObject({ value: { code } });
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory)),
  );
});

describe('SystemRepo selection outcomes', () => {
  it.effect.each(['changes', 'subscription position'] as const)(
    'requires the same %s on the inheriting Users release',
    field =>
      Effect.gen(function* () {
        const { binding, evaluations, readEvaluatedCommand } =
          yield* serviceEvidence;
        const payload = yield* encodeSelectionPayload(binding, {
          _tag: 'Initial',
          sourceIndex: 0,
          changes: {
            upserted: [],
            deleted: [{ modelName: 'teamInvitation', id: 'inv_offer' }],
          },
        });
        const patch = field === 'changes' ? { payload } : { sourceIndex: 1 };
        readEvaluatedCommand.mockResolvedValueOnce(
          reply({ ...evaluations[0], ...patch }),
        );
        const result = yield* Effect.exit(
          verifyAggregateSelection({ binding, through: 0, serviceVersion: 2 }),
        );
        expect(Exit.findErrorOption(result)).toMatchObject({
          value: { code: 'selection-outcome-mismatch' },
        });
      }),
  );

  it.effect.each(['original', 'replay'] as const)(
    'refuses a failed Users %s when the other release succeeded',
    failed =>
      Effect.gen(function* () {
        const { binding, evaluations, executeCommand, readEvaluatedCommand } =
          yield* serviceEvidence;
        const read =
          failed === 'original' ? executeCommand : readEvaluatedCommand;
        read.mockResolvedValueOnce(
          reply({ ...evaluations[0], outcome: failure }),
        );
        const result = yield* Effect.exit(
          verifyAggregateSelection({ binding, through: 0, serviceVersion: 2 }),
        );
        expect(Exit.findErrorOption(result)).toMatchObject({
          value: { code: 'selection-outcome-failed' },
        });
      }),
  );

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
          executeCommand,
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
        expect(executeCommand.mock.calls).toEqual(
          indices.map(serviceIndex => [{ serviceIndex }]),
        );
        if (serviceVersion === 1) {
          expect(serviceRepo).not.toHaveBeenCalled();
          return;
        }
        expect(serviceRepo).toHaveBeenCalledWith('svr_chatroom/users/2');
        expect(catchupCommands.mock.calls).toEqual(
          indices.map(index => [index]),
        );
        expect(readEvaluatedCommand.mock.calls).toEqual(
          indices.map(serviceIndex => [{ serviceIndex }]),
        );
      }),
  );

  it.effect('rejects a Team baseline beyond the Users catch-up position', () =>
    Effect.gen(function* () {
      const {
        binding,
        evaluations,
        executeCommand,
        getAggregateSelectionAssignments,
      } = yield* serviceEvidence;
      const sourceIndex = 42;
      getAggregateSelectionAssignments.mockResolvedValueOnce(
        reply([{ ...initial, sourceIndex }]),
      );
      executeCommand.mockResolvedValueOnce(
        reply({
          ...evaluations[0]!,
          sourceIndex,
          payload: yield* encodeSelectionPayload(binding, {
            _tag: 'Initial',
            sourceIndex,
            changes,
          }),
        }),
      );
      const result = yield* Effect.exit(
        verifyAggregateSelection({ binding, through: 40 }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'selection-outcome-mismatch' },
      });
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
  ])('refuses a Users evaluation with a different $name', ({ patch }) =>
    Effect.gen(function* () {
      const { binding, evaluations, executeCommand } = yield* serviceEvidence;
      executeCommand.mockResolvedValueOnce(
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
    {
      name: 'Aggregate address',
      bindingChange: { aggregateId: 'blue' },
      sourceIndex: 0,
    },
    {
      name: 'publisher Actor',
      bindingChange: { actorName: 'admin' },
      sourceIndex: 0,
    },
    { name: 'source position', bindingChange: {}, sourceIndex: 1 },
  ])(
    'refuses a retained payload with a different $name',
    ({ bindingChange, sourceIndex }) =>
      Effect.gen(function* () {
        const { binding, evaluations, executeCommand } = yield* serviceEvidence;
        const payload = yield* encodeSelectionPayload(
          { ...binding, ...bindingChange },
          {
            _tag: 'Initial',
            sourceIndex,
            changes,
          },
        );
        executeCommand.mockResolvedValueOnce(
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
