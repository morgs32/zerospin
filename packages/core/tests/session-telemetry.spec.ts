import { describe, expect, it } from '@effect/vitest';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { MonotonicFactory } from '@zerospin/core/services/MonotonicFactory';
import { makeServiceSession } from '@zerospin/core/serviceSession/make/makeServiceSession';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import {
  captureTelemetry,
  makeFn,
  makeRpcEnvelope,
  makeTelemetryCollector,
  TelemetryCollector,
  type ILogRecord,
} from '@zerospin/logger';
import { CuidFactory, primitives } from '@zerospin/shapes';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

describe('Session telemetry', () => {
  it.effect(
    'collects completed function spans with value snapshots only in profile mode',
    () =>
      Effect.gen(function* () {
        const payload = { secret: 'do-not-record', note: 'x'.repeat(3_000) };
        const multiply = makeFn('multiply')(
          function (
            this: { factor: number },
            value: number,
            details: { secret: string; note: string },
          ) {
            return Effect.succeed({ value: this.factor * value, details }).pipe(
              Effect.withSpan('multiply.child'),
            );
          },
          effect => makeRpcEnvelope(effect),
        );
        expect(multiply.length).toBe(2);
        const envelope = yield* multiply.call({ factor: 3 }, 2, payload);
        expect(envelope.result).toEqual({
          _tag: 'Success',
          success: { value: 6, details: payload },
        });
        const span = envelope.telemetry.spans.find(
          item => item.name === 'multiply',
        );
        const attributes = span?.attributes;
        expect(span).toMatchObject({ status: 'ok', parentSpanId: null });
        expect(
          envelope.telemetry.spans.find(item => item.name === 'multiply.child'),
        ).toMatchObject({ parentSpanId: span?.spanId });
        expect(attributes?.['function.definition']).toBeUndefined();
        expect(attributes?.['function.invocation']).toBeUndefined();
        if (process.env['ZEROSPIN_PROFILE'] === '1') {
          expect(attributes?.['function.arguments']).toMatchObject([
            2,
            { secret: '[Redacted]' },
          ]);
          expect(attributes?.['function.result']).toMatchObject({
            value: 6,
            details: { secret: '[Redacted]' },
          });
          expect(attributes?.['function.exit']).toEqual({
            _tag: 'Success',
          });
          const recorded = JSON.stringify(attributes);
          expect(recorded).toContain('[truncated]');
          expect(recorded).not.toContain(payload.secret);
          expect(recorded).not.toContain(payload.note);
        } else {
          for (const key of [
            'function.arguments',
            'function.result',
            'function.exit',
          ]) {
            expect(attributes?.[key]).toBeUndefined();
          }
        }
      }),
  );

  it.effect(
    'retains the original failure and native Effect function trace',
    () =>
      Effect.gen(function* () {
        const failure = { code: 'make-fn-refused' };
        const reject = makeFn('reject')({ self: { failure } }, function* () {
          return yield* Effect.fail(this.failure);
        });
        const captured = yield* captureTelemetry(reject());
        if (!Exit.isFailure(captured.exit)) {
          throw new Error('Expected a refusal');
        }
        expect(Cause.squash(captured.exit.cause)).toBe(failure);
        const span = captured.telemetry.spans.find(
          item => item.name === 'reject',
        );
        const attributes = span?.attributes;
        expect(span).toMatchObject({ status: 'error', parentSpanId: null });
        expect(attributes?.['error.cause']).toContain('make-fn-refused');
        expect(attributes?.['error.cause']).toContain('reject');
        if (process.env['ZEROSPIN_PROFILE'] === '1') {
          expect(attributes?.['function.exit']).toMatchObject({
            _tag: 'Failure',
            reasons: [{ _tag: 'Fail', error: failure }],
          });
        } else {
          expect(attributes?.['function.exit']).toBeUndefined();
        }
      }),
  );

  const member = {
    systemName: 'telemetry',
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'member',
    models: {},
    contracts: {},
  };
  function runtime() {
    const context = Context.make(CuidFactory, () =>
      Effect.succeed('telemetry'),
    ).pipe(
      Context.add(MonotonicFactory, () => Effect.succeed('mono')),
      Context.add(TelemetryCollector, makeTelemetryCollector()),
    );
    return {
      execution: {
        runSync: Effect.runSyncWith(context),
        runPromise: Effect.runPromiseWith(context),
      },
      onTerminalFailure: () => {},
    };
  }
  const log = {
    logId: 'lgr_transaction',
    createdAt: 0,
    level: 'info',
    message: 'evaluating',
    source: 'test',
    payload: null,
    traceId: null,
    spanId: null,
  } satisfies ILogRecord;

  // 1. Commit a log and release in the observer. 2. Drain local and remote logs before the next publication.
  it.effect.each([
    {
      name: 'Aggregate',
      open: () =>
        makeAggregateSession({
          ...runtime(),
          sessionDefinition: makeAggregateSessionDefinition<ISystem>()({
            identity: makeIdentity({ userId: primitives.text() }),
            ...member,
            aggregateName: 'account',
            aggregateVersion: 1,
            claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
          }),
        }),
    },
    {
      name: 'Service',
      open: () =>
        makeServiceSession({
          ...runtime(),
          models: {},
          sessionDefinition: makeServiceSessionDefinition({
            identity: makeIdentity({ userId: primitives.text() }),
            ...member,
            serviceName: 'catalog',
            serviceVersion: 1,
            claimsSchema: Schema.Struct({}),
          }),
        }),
    },
  ])(
    '$name publishes after SQL and drains synchronously without resurrecting flushed logs',
    ({ open }) =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb({});
        const session = open();
        const collector = session.store.getState().telemetryCollector;
        const publications: (readonly ILogRecord[])[] = [];
        const unsubscribe = session.store.subscribe((state, previous) => {
          if (state.telemetry === previous.telemetry) return;
          publications.push(state.telemetry.logs);
          db.$client.sqlite3.exec(db.$client.db, 'BEGIN IMMEDIATE; ROLLBACK;');
          if (publications.length === 1) session.release();
        });
        // 1 — Publication must wait for SQL to commit.
        yield* makeTx('collectTelemetryInsideSql')(function* () {
          collector.addLog(log);
        })(db);
        expect(publications).toEqual([]);
        yield* Effect.promise(() => Promise.resolve());
        expect(publications).toEqual([[log]]);
        expect(session.store.getState().status).toBe('disposed');
        expect(collector.flushOwn().logs).toEqual([log]);
        expect(collector.flush().logs).toEqual([log]);

        // 2 — A queued publication must not resurrect flushed logs.
        const own = { ...log, logId: 'lgr_own' } satisfies ILogRecord;
        const remote = { ...log, logId: 'lgr_remote' } satisfies ILogRecord;
        const afterFlush = {
          ...log,
          logId: 'lgr_after_flush',
        } satisfies ILogRecord;
        collector.addLog(own);
        collector.merge({ spans: [], logs: [remote], links: [] });
        expect(collector.flushOwn().logs).toEqual([own]);
        expect(collector.flush().logs).toEqual([own, remote]);
        collector.addLog(afterFlush);
        expect(publications).toHaveLength(1);
        yield* Effect.promise(() => Promise.resolve());
        expect(publications).toEqual([[log], [afterFlush]]);
        expect(collector.flushOwn().logs).toEqual([afterFlush]);
        expect(collector.flush().logs).toEqual([afterFlush]);
        yield* Effect.promise(() => Promise.resolve());
        expect(publications).toEqual([[log], [afterFlush], []]);
        unsubscribe();
      }),
  );
});
