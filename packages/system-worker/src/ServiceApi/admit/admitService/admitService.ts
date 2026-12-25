import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IAdmissionRequest } from '@zerospin/core/identity/types';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Schema from 'effect/Schema';

import { bindProjection } from '../../../projection/actorProjection.js';

import { authenticateServiceClaims } from './utils/authenticateServiceClaims.js';

/** Authenticate one exact service actor and bind its exposed selections. */
export const admitService = makeFn('ServiceApi.admitService', { root: true })(
  function* (props: {
    serviceName: string;
    serviceVersion: number;
    actorName: string;
    actorVersion: number;
    request: IAdmissionRequest;
  }) {
    const { serviceName, serviceVersion, actorName, actorVersion, request } =
      props;
    const system = yield* System;
    const serviceRelease =
      system.services[serviceName]?.releases[serviceVersion];
    if (serviceRelease === undefined) {
      return yield* makeZerospinError({
        code: 'identity-service-unavailable',
        message: 'The requested service version is unavailable',
      });
    }
    const actor = serviceRelease.actors[actorName];
    if (actor === undefined || actor.version !== actorVersion) {
      return yield* makeZerospinError('actor-version-unsupported');
    }
    const verified = yield* authenticateServiceClaims({
      actor,
      request,
    });
    const claims = yield* Schema.decodeUnknownEffect(ActorFactsSchema)(
      verified,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'identity-result-invalid',
        prefix: 'Invalid Service Actor facts',
      }),
    );
    return {
      claims,
      projection: yield* bindProjection({ actor, identity: claims.identity }),
    };
  },
);
