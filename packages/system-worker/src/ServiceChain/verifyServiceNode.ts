import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';

import { getServiceChain } from './getServiceChain.js';
import type { IServiceNodeRegistration } from './registerServiceNodeTx.js';

/** A production Node binds on its first push. Check any existing binding without creating one. */
export const verifyServiceNode = Effect.fn('verifyServiceNode')(function* (
  props: Omit<IServiceNodeRegistration, 'create'> & {
    systemId: string;
    serviceName: string;
  },
) {
  const {
    systemId,
    serviceName,
    nodeId,
    serviceVersion,
    sessionName,
    actorName,
    actorVersion,
    claims,
  } = props;
  const chain = yield* getServiceChain({ key: { systemId, serviceName } });
  return yield* Effect.promise(() =>
    chain.registerNode({
      nodeId,
      serviceVersion,
      sessionName,
      actorName,
      actorVersion,
      claims,
      create: false,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});
