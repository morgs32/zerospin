import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IDb } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { validateServiceSessionLock } from '@zerospin/system-worker/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

/*
 * ServiceVersionRepo holds the execution permit while an optional
 * Actor policy reads the committed Service view.
 *
 * 1. Validate the lock even when no policy is declared.
 * 2. Prepare owner reads and decode verified claims.
 * 3. Invoke the policy before releasing the checked lock.
 */
export const authorizeServiceSession = makeFn(
  'ServiceVersionRepo.authorizeServiceSession',
)(function* (props: {
  serviceName: string;
  serviceVersion: number;
  serviceSessionLock: IServiceSessionLock;
  sessionName: string;
  claims: Readonly<Record<string, unknown>>;
  db: IDb;
  execution: Semaphore.Semaphore;
}) {
  const {
    db,
    sessionName,
    serviceName,
    claims,
    serviceVersion,
    serviceSessionLock,
    execution,
  } = props;
  return yield* execution.withPermits(1)(
    Effect.gen(function* () {
      // 1 — Authorization can restrict a session but cannot extend its declarations.
      const selected = yield* validateServiceSessionLock({
        serviceName,
        serviceVersion,
        sessionName,
        serviceSessionLock,
      });
      const { actor, serviceRelease } = selected;
      if (!actor.claimsSchema || !actor.session) {
        return yield* makeZerospinError('admission-policy-invalid');
      }
      const authorize = actor.authorize;
      if (typeof authorize !== 'function') {
        return selected.serviceSessionLock;
      }

      // 2 — The policy can read owner models outside the exposed selection.
      for (const modelName of Object.keys(serviceRelease.models)) {
        if (db.query[modelName] === undefined) {
          return yield* makeZerospinError({
            code: 'service-authorization-readable-query-required',
            message: `Service authorization cannot resolve model query "${modelName}"`,
          });
        }
      }

      const context: Context.Context<unknown> =
        yield* Effect.context<unknown>();

      const decodedClaims = yield* Schema.decodeUnknownEffect(
        actor.claimsSchema,
      )(claims, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'authorization-claims-invalid',
          prefix: 'Invalid actor claims',
        }),
      );

      // 3 — The callback has read access and cannot mutate the Service directly.
      yield* Effect.suspend(() =>
        authorize.call(actor, {
          sessionName,
          identity: decodedClaims.identity,
          claims: decodedClaims.claims,
          db: makeContractReadDb({ db, models: actor.db.models }),
        }),
      ).pipe(
        Effect.provideContext(context),
        program => provideReleaseLayer(serviceRelease, program),
        program =>
          runAuthoredCallback({
            program,
            code: 'service-authorization-failed',
          }),
      );
      return selected.serviceSessionLock;
    }).pipe(Effect.scoped),
  );
});
