import type { IDb } from '@zerospin/core/drizzle/types';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import {
  findHostedOwnerSpec,
  hasHostedPin,
  HostedReleaseRequestSchema,
  readHostedPins,
} from '../hostedCatalog.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

function declaresSubscription(
  spec: ISystemSpec,
  source: IOwnerRelease,
  subscriber: IOwnerRelease,
) {
  if ('aggregateName' in source && 'serviceName' in subscriber) {
    const release =
      spec.services[subscriber.serviceName]?.releases[
        subscriber.serviceVersion
      ];
    return Object.values(release?.subscriptions ?? {}).some(
      subscription =>
        subscription.aggregateName === source.aggregateName &&
        subscription.aggregateVersion === source.aggregateVersion,
    );
  }
  if ('serviceName' in source && 'aggregateName' in subscriber) {
    const release =
      spec.aggregates[subscriber.aggregateName]?.releases[
        subscriber.aggregateVersion
      ];
    return Object.values(release?.subscriptions ?? {}).some(
      subscription =>
        subscription.serviceName === source.serviceName &&
        subscription.serviceVersion === source.serviceVersion,
    );
  }
  return false;
}

export const getHostedSystemSpec = Effect.fn('SystemRepo.getHostedSystemSpec')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    kv: DurableObjectStorage['kv'];
    activate: () => Promise<void>;
    input: { scope: unknown; versionId: unknown; subscriber?: unknown };
  }) {
    const { db, kv, activate, input } = props;
    const { scope, versionId, subscriber } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        ...HostedReleaseRequestSchema.fields,
        subscriber: Schema.optional(OwnerReleaseSchema),
      }),
    )(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'system-spec-invalid',
        prefix: 'Invalid hosted SystemSpec request',
      }),
    );
    yield* Effect.promise(activate);
    // The serving catalog can retain the source while omitting its subscriber.
    // Resolve the subscriber's snapshot and authenticate the source in that snapshot.
    if (subscriber) {
      const retained = yield* getAcceptedSystemSpec({
        db,
        selection: subscriber,
      });
      if (!retained || 'agentName' in scope.release) {
        return yield* makeZerospinError('system-spec-not-accepted');
      }
      const pins = readHostedPins(kv, retained.hash);
      if (
        !hasHostedPin(scope, versionId, pins) ||
        !pins.some(pin => isEqual(pin.release, subscriber)) ||
        !declaresSubscription(retained, scope.release, subscriber)
      ) {
        return yield* makeZerospinError('system-spec-not-accepted');
      }
      return retained;
    }
    const hash = readCurrentSystemSpecHash(db);
    const spec =
      hash && hasHostedPin(scope, versionId, readHostedPins(kv, hash))
        ? yield* getAcceptedSystemSpec({ db, selection: hash })
        : yield* findHostedOwnerSpec(db, kv, scope, versionId);
    if (!spec) return yield* makeZerospinError('system-spec-not-accepted');
    return spec;
  },
);
