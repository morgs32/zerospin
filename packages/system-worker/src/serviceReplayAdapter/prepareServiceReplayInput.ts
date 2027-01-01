import { PreparedFactFieldsSchema } from '@zerospin/core/actor/adaptActorFacts';
import { ActorCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { PREPARE_SERVICE_REPLAY_PATH } from '@zerospin/core/system/ownerReleaseDeployment';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import { deserialize, serialize } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import { findReplayContractVersion } from '../ownerOperations/findReplayContractVersion.js';
import { ownerReleaseFetch } from '../ownerOperations/ownerReleaseFetch.js';
import { readServiceCommand } from '../ServiceChain/readServiceCommand.js';
import { serviceChainName } from '../ServiceChain/serviceChainName.js';

import {
  PreparedServiceReplayInputSchema,
  type ServiceReplaySourceRequestSchema,
} from './prepareServiceReplaySource.js';

const ServiceReplayRequestSchema = Schema.Struct({
  ...serviceChainName.keyCodec.fields,
  serviceIndex: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  commandId: ActorCommandSchema.fields.id,
  receivingServiceVersion: VersionSchema,
  receivingIdentity: Schema.optionalKey(PreparedFactFieldsSchema),
});
export type IServiceReplayRequest = typeof ServiceReplayRequestSchema.Type;

/** Read finalized provenance on the stable Chain before invoking its registered source Worker. */
export const prepareServiceReplayInput = Effect.fn(
  'ServiceChain.prepareServiceReplayInput',
)(function* (props: {
  activate: () => Promise<void>;
  request: IServiceReplayRequest;
  key: { systemId: string; serviceName: string };
  db: Parameters<typeof readServiceCommand>[0]['db'];
  env: object;
}) {
  const { key, db, env } = props;
  const request = yield* Schema.decodeUnknownEffect(ServiceReplayRequestSchema)(
    props.request,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'service-replay-adapter-request-invalid',
      prefix: 'Invalid Service replay adapter request',
    }),
  );
  if (
    request.systemId !== key.systemId ||
    request.serviceName !== key.serviceName
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  yield* Effect.promise(props.activate);
  const command = yield* readServiceCommand({
    db,
    key,
    serviceIndex: request.serviceIndex,
  });
  if (
    command === null ||
    command.origin === 'subscription' ||
    command.outcome === null ||
    command.serviceIndex !== request.serviceIndex ||
    command.id !== request.commandId ||
    command.serviceName !== key.serviceName
  ) {
    return yield* makeZerospinError('service-replay-adapter-source-invalid');
  }
  const spec = yield* getSystemSpec(key.systemId, {
    serviceName: key.serviceName,
    serviceVersion: request.receivingServiceVersion,
  });
  const owner = spec.services[key.serviceName];
  const receivingRelease = owner?.releases[request.receivingServiceVersion];
  if (
    owner === undefined ||
    receivingRelease === undefined ||
    receivingRelease.version === command.serviceVersion
  ) {
    return yield* makeZerospinError('service-replay-adapter-binding-invalid');
  }
  const headers = new Headers();
  const binding = ownerReleaseFetch(env, command, headers);
  if (!binding) {
    return yield* makeZerospinError(
      'service-replay-adapter-source-unavailable',
    );
  }
  const receivingActorVersion =
    'actorName' in command
      ? (receivingRelease.actors[command.actorName] ?? null)
      : null;
  const receivingContractVersion = findReplayContractVersion(
    owner,
    receivingRelease,
    command,
  );
  const needsReceivingIdentity =
    'actorName' in command &&
    command.actorAccess?._tag === 'Authorized' &&
    receivingActorVersion !== null &&
    receivingActorVersion > command.actorVersion &&
    receivingContractVersion !== null &&
    receivingContractVersion < command.contractVersion;
  if (request.receivingIdentity !== undefined && !needsReceivingIdentity) {
    return yield* makeZerospinError('service-replay-adapter-request-invalid');
  }
  const sourceRequest = {
    command,
    receivingActorVersion,
    receivingContractVersion,
    ...(request.receivingIdentity === undefined
      ? {}
      : { receivingIdentity: request.receivingIdentity }),
  } satisfies typeof ServiceReplaySourceRequestSchema.Type;
  const result = yield* Effect.tryPromise({
    try: async signal => {
      const response: Response = await binding.fetch(
        new Request(
          new URL(
            PREPARE_SERVICE_REPLAY_PATH,
            'https://owner-release.internal',
          ),
          {
            method: 'POST',
            body: serialize(sourceRequest),
            signal,
            headers,
          },
        ),
      );
      if (!response.ok) {
        throw new Error('Service replay source returned ' + response.status);
      }
      return deserialize(await response.text());
    },
    catch: error =>
      ensureZerospinError({
        code: 'service-replay-adapter-source-failed',
        error,
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: '3 seconds',
      orElse: () =>
        Effect.fail(makeZerospinError('service-replay-adapter-source-timeout')),
    }),
  );
  const prepared = yield* Schema.decodeUnknownEffect(
    PreparedServiceReplayInputSchema,
  )(result, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-replay-adapter-output-invalid',
      prefix: 'Invalid Service replay adapter output',
    }),
  );
  if (
    (prepared._tag === 'AwaitingReceivingIdentity' &&
      (!needsReceivingIdentity || request.receivingIdentity !== undefined)) ||
    (prepared._tag === 'Prepared' &&
      needsReceivingIdentity &&
      request.receivingIdentity === undefined)
  ) {
    return yield* makeZerospinError('service-replay-adapter-output-invalid');
  }
  return prepared;
});
