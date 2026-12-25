import { expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as TestClock from 'effect/testing/TestClock';

import {
  awaitInvocationDelivery,
  evaluateForegroundCommand,
} from '../../src/externalOperations/evaluateForegroundCommand.ts';
import type {
  IInvocationInspection,
  ServiceExternalContinuationSchema,
} from '../../src/externalOperations/invocationStorage.ts';
import { makeCallerLifetime } from '../../src/SystemApi/makeCallerLifetime.ts';

const position = { parentCommandId: 'cmd_parent', operationIndex: 0 } as const;
const submission = {
  ...position,
  parentServiceIndex: 1,
  command: {
    kind: 'continuation',
    origin: 'external',
    branch: 'onSuccess',
    serviceName: 'reservations',
    serviceVersion: 1,
    commandName: 'recordReservationObservation',
    contractVersion: 1,
    payload: null,
  },
  failure: {
    _tag: 'ZerospinError',
    code: 'external-continuation-payload-failed',
    message: 'Mapping failed',
    status: null,
    extra: null,
  },
} as const satisfies typeof ServiceExternalContinuationSchema.Type;

it.effect(
  'reports a disconnected foreground caller when the lifetime stream errors',
  () =>
    Effect.gen(function* () {
      const callerLifetime = new ReadableStream<Uint8Array>({
        start: controller => controller.error(new Error('Caller disconnected')),
      });
      const failure = yield* Effect.flip(
        evaluateForegroundCommand(
          1,
          () => Effect.never,
          () => Effect.never,
          callerLifetime,
        ),
      );
      expect(failure).toMatchObject({ code: 'foreground-caller-disconnected' });
    }),
);

it('closes the caller lifetime when disposed before the Chain acquires a reader', async () => {
  const controller = new AbortController();
  const lifetime = makeCallerLifetime(controller.signal);
  lifetime[Symbol.dispose]();
  lifetime[Symbol.dispose]();
  controller.abort();
  const reader = lifetime.stream.getReader();
  expect((await reader.read()).done).toBe(true);
  reader.releaseLock();
});

it.effect(
  'cancels the caller lifetime stream when foreground evaluation succeeds',
  () =>
    Effect.gen(function* () {
      const reading = Promise.withResolvers<void>();
      let cancelled = false;
      const callerLifetime = new ReadableStream<Uint8Array>(
        {
          pull: () => reading.resolve(),
          cancel: () => {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      const outcome = {
        result: { _tag: 'Success', success: null },
        finalizedAt: new Date(0),
      } as const;
      const result = yield* evaluateForegroundCommand(
        1,
        () =>
          Effect.promise(async () => {
            await reading.promise;
            return { id: 'cmd_parent' as const, outcome, operations: [] };
          }),
        () => Effect.die('Expected no external operations'),
        callerLifetime,
      );
      expect(result).toEqual(outcome);
      expect(cancelled).toBe(true);
      expect(callerLifetime.locked).toBe(false);
    }),
);

it.effect(
  'waits for the executor when a competing callback is admitted before its assignment is enqueued',
  () =>
    Effect.gen(function* () {
      const assignment = { enqueueIndex: 2, continuationAdmitted: false };
      let inspection: IInvocationInspection<typeof submission> = {
        acknowledgedEnqueueIndex: 1,
        invocation: null,
      };
      const waiter = yield* awaitInvocationDelivery(
        () => assignment,
        Effect.sync(() => inspection),
      ).pipe(Effect.forkChild);

      assignment.continuationAdmitted = true;
      yield* TestClock.adjust('1 second');
      expect(waiter.pollUnsafe()).toBeUndefined();

      const conflict = {
        _tag: 'ZerospinError',
        code: 'external-continuation-content-conflict',
        message: 'Continuation differs from the admitted command',
        status: null,
        extra: { ...position },
      } as const;
      inspection = {
        acknowledgedEnqueueIndex: 2,
        invocation: {
          ...position,
          enqueueIndex: 2,
          status: 'conflict',
          submission,
          conflict,
        },
      };
      yield* TestClock.adjust('1 second');
      expect(yield* Effect.flip(Fiber.join(waiter))).toEqual(conflict);
    }),
);

it.effect(
  'finishes after the executor delivered its callback while the Chain still awaits the enqueue acknowledgement',
  () =>
    Effect.gen(function* () {
      const waiter = yield* awaitInvocationDelivery(
        () => ({ enqueueIndex: 2, continuationAdmitted: true }),
        Effect.succeed({ acknowledgedEnqueueIndex: 2, invocation: null }),
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust('1 second');
      expect(waiter.pollUnsafe()).toEqual(Exit.succeed(undefined));
    }),
);
