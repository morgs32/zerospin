import { assert, describe, expect, it } from '@effect/vitest';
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
import {
  aggregateSubscriptionUpdate,
  serviceSubscriptionUpdate,
} from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { readServiceCommand } from '../../../packages/system-worker/src/ServiceChain/readServiceCommand.ts';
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
    code: 'selection-failed',
    message: 'Subscription update failed',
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

const serviceEvidence = Effect.sync(() => {
  const binding = invitations;
  const admitted = [initial, delta, later].map(
    ({ id, sourceIndex, destinationIndex }, index) => ({
      ...serviceSubscriptionUpdate(
        binding,
        index === 0
          ? {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex,
              changes,
            }
          : {
              _tag: 'Delta',
              sourceIndex,
              previousSourceIndex: index === 1 ? 0 : 40,
              changes,
            },
      ),
      id,
      serviceIndex: destinationIndex,
      admittedAt: new Date(0),
    }),
  );
  const evaluations: IEvaluatedServiceCommand[] = admitted.map(command => ({
    ...command,
    outcome: success,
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

const aggregateEvidence = Effect.sync(() => {
  const [binding] = getServiceSelectionSubscriptions(profileSpec, organization);
  if (!binding) {
    throw new Error('Missing Organization profiles subscription');
  }
  const request = { binding, through: 43 };
  const assignment = { ...initial, sourceIndex: 43 };
  const admitted = {
    ...aggregateSubscriptionUpdate(binding, {
      _tag: 'Initial',
      previousEndCommandId: null,
      sourceIndex: 43,
      changes,
    }),
    id: initial.id,
    aggregateIndex: 2,
    admittedAt: new Date(0),
  };
  const evaluated = {
    ...admitted,
    outcome: success,
    operations: [],
    dispositionChainHash: '0'.repeat(64),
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

describe('ServiceChain subscription admission', () => {
  it.effect(
    'acknowledges and recovers the assignment while Users is unavailable',
    () =>
      Effect.gen(function* () {
        const serviceRepo = vi.fn(() => {
          throw new Error('Users unavailable');
        });
        Object.assign(env, {
          SERVICE_VERSION_REPO: { getByName: serviceRepo },
        });
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const key = { systemId: 'chatroom', serviceName: 'users' };
        const request = {
          db,
          key,
          registered,
          commitWithRecovery: identity,
          delivery: {
            source: team,
            binding: invitations,
            input: {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 0,
              changes,
            } as const,
          },
        };
        const assignment = yield* admitAggregateSelection(request);
        expect(yield* admitAggregateSelection(request)).toEqual(assignment);
        expect(assignment).toEqual({
          binding: invitations,
          sourceIndex: 0,
          destinationIndex: 1,
          id: expect.any(String),
        });
        expect(yield* readServiceCommand({ db, key, serviceIndex: 1 })).toEqual(
          {
            id: assignment.id,
            admittedAt: expect.any(Date),
            serviceName: 'users',
            serviceIndex: 1,
            commandName: 'startSubscription',
            contractVersion: 1,
            origin: 'subscription',
            publisherName: 'team',
            publisherVersion: 2,
            sourceIndex: 0,
            payload: {
              subscription: 'invitationPublisher',
              sourceAggregateId: 'red',
              rows: [],
            },
          },
        );
        expect(serviceRepo).not.toHaveBeenCalled();
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory)),
  );
});

describe('SystemRepo selection outcomes', () => {
  it.effect.each([1, 2])(
    'requires the exact Users v%s evaluation even when the Chain acknowledged delivery',
    serviceVersion =>
      Effect.gen(function* () {
        const {
          binding,
          readEvaluatedCommand,
          serviceRepo,
          executeCommandsThrough,
          catchupCommands,
        } = yield* serviceEvidence;
        readEvaluatedCommand.mockResolvedValue(
          reply(undefined, 'service-committed-result-missing'),
        );
        const result = yield* Effect.exit(
          verifyAggregateSelection({ binding, through: 0, serviceVersion }),
        );
        expect(Exit.findErrorOption(result)).toMatchObject({
          value: { code: 'selection-outcome-missing' },
        });
        expect(serviceRepo).toHaveBeenCalledWith(
          `svr_chatroom/users/${serviceVersion}`,
        );
        expect(executeCommandsThrough).toHaveBeenCalledExactlyOnceWith(2);
        expect(catchupCommands).toHaveBeenCalledExactlyOnceWith(2);
        expect(readEvaluatedCommand).toHaveBeenCalledTimes(2);
      }),
  );

  it.effect.each([
    { through: 0, serviceVersion: 1, indices: [2] },
    { through: 42, serviceVersion: 1, indices: [2, 5, 8] },
    { through: 42, serviceVersion: 2, indices: [2, 5, 8] },
  ])(
    'checks the assigned positions on Users v$serviceVersion through $through',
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
          `svr_chatroom/users/${serviceVersion}`,
        );
        expect(executeCommandsThrough).not.toHaveBeenCalled();
        expect(catchupCommands).not.toHaveBeenCalled();
        expect(
          readEvaluatedCommand.mock.calls.map(
            ([{ serviceIndex }]) => serviceIndex,
          ),
        ).toEqual(indices);
      }),
  );

  it.effect('rejects a Team baseline beyond the Users catch-up position', () =>
    Effect.gen(function* () {
      const { binding, getAggregateSelectionAssignments } =
        yield* serviceEvidence;
      getAggregateSelectionAssignments.mockResolvedValueOnce(
        reply([{ ...initial, sourceIndex: 42 }]),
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
    { name: 'publisher release', patch: { publisherVersion: 3 } },
    { name: 'publisher', patch: { publisherName: 'organization' } },
    { name: 'destination index', patch: { serviceIndex: 3 } },
    { name: 'command ID', patch: { id: 'cmd_other' } },
    { name: 'source position', patch: { sourceIndex: 1 } },
    { name: 'command name', patch: { commandName: 'applySubscriptionDelta' } },
    { name: 'origin', patch: { origin: 'operation' } },
    { name: 'contract', patch: { contractVersion: 2 } },
    { name: 'admission time', patch: { admittedAt: new Date(1) } },
    {
      name: 'success value',
      patch: { outcome: { ...success, success: true } },
    },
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
    { name: 'Aggregate address', patch: { sourceAggregateId: 'blue' } },
    { name: 'subscription', patch: { subscription: 'admin' } },
  ])('refuses a retained payload with a different $name', ({ patch }) =>
    Effect.gen(function* () {
      const { binding, evaluations, readEvaluatedCommand } =
        yield* serviceEvidence;
      const command = evaluations[0]!;
      assert(command.origin === 'subscription');
      readEvaluatedCommand.mockResolvedValueOnce(
        reply({ ...command, payload: { ...command.payload, ...patch } }),
      );
      const result = yield* Effect.exit(
        verifyAggregateSelection({ binding, through: 0, serviceVersion: 2 }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'selection-outcome-mismatch' },
      });
    }),
  );

  it.effect(
    'checks the frozen baseline on the exact Organization release',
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
        expect(executeCommandsThrough).not.toHaveBeenCalled();
        expect(catchupCommands).not.toHaveBeenCalled();
        expect(readEvaluatedCommand).toHaveBeenCalledWith(
          expect.objectContaining({ aggregateIndex: 2 }),
        );
      }),
  );

  it.effect.each([
    { name: 'another Organization', patch: { aggregateId: 'beacon' } },
    { name: 'another Aggregate', patch: { aggregateName: 'team' } },
    { name: 'another publisher', patch: { publisherName: 'accounts' } },
    {
      name: 'an end instead of a baseline',
      patch: {
        commandName: 'endSubscription',
        payload: { subscription: 'memberProfilePublisher' },
      },
    },
    { name: 'another publisher release', patch: { publisherVersion: 2 } },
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
      readEvaluatedCommand.mockResolvedValue(reply(undefined, error));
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
