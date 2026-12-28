import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateApi } from '../../AggregateApi/AggregateApi.js';
import { AggregateApiFailure } from '../../AggregateApi/AggregateApiFailure/AggregateApiFailure.js';
import { requireDevelopmentSystemReady } from '../../developmentHistory.js';
import { findExecutableOwnerSpec } from '../../getSystemSpec/getSystemSpec.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { checkPublishableApiKey } from '../checkPublishableApiKey/checkPublishableApiKey.js';

/** Validate input before admission; construct the capability after optional telemetry delivery. */
export const aggregate = rpcMethod({
  name: 'GatewayApi.aggregate',
  schema: Schema.Struct({
    publishableKey: Schema.String,
    systemName: Schema.String,
    name: Schema.String,
    version: VersionSchema,
    actorName: Schema.String,
    actorVersion: VersionSchema,
  }),
  parseError: {
    code: 'aggregate-api-arguments-invalid',
    prefix: 'Invalid aggregate capability arguments',
  },
})(
  function* (request) {
    const {
      publishableKey,
      systemName,
      name,
      version,
      actorName,
      actorVersion,
    } = request;
    const policy = {
      environment: env.ZEROSPIN_ENVIRONMENT,
      secretKey: env.ZEROSPIN_SECRET_KEY,
      publishableKey: env.ZEROSPIN_PUBLISHABLE_KEY,
    };
    yield* checkPublishableApiKey({
      apiKey: publishableKey,
      policy,
    });
    if (systemName !== env.ZEROSPIN_SYSTEM_NAME) {
      return yield* Effect.fail(
        makeZerospinError({
          code: 'identity-system-name-mismatch',
          message: 'Requested system differs from the configured system',
        }),
      );
    }
    const spec = yield* findExecutableOwnerSpec({
      release: { aggregateName: name, aggregateVersion: version },
    });
    if (spec === null) {
      yield* requireDevelopmentSystemReady();
      return yield* Effect.fail(
        makeZerospinError('identity-aggregate-unavailable'),
      );
    }
    return {
      systemName,
      aggregateName: name,
      aggregateVersion: version,
      actorName,
      actorVersion,
    };
  },
  {
    onSuccess: state => new AggregateApi(state),
    onFailure: failure => new AggregateApiFailure(failure),
  },
);
