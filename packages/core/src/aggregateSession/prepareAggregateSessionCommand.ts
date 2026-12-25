import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { isOrdinaryContract } from '../contracts/make/constructContractRelease.ts';
import { prepareAggregateInvocation } from '../contracts/prepare/prepareAggregateInvocation.ts';
import type { IAggregateContractRelease } from '../contracts/types.ts';
import { validateCurrentPayload } from '../contracts/validatePayload.ts';
import { protectedKeys } from '../identity/makeIdentity.ts';
import { bindSessionPayload } from '../sessionExecution/bindSessionPayload.ts';

import { getAggregateSessionContract } from './executionDefinition.ts';
import type { IInitializedAggregateSession } from './makeInitializedAggregateSession.ts';
import { SessionIdentityClaimsSchema } from './sessionIdentityBindings.ts';

/** Prepare input against the canonical contract and the bound Session identity. */
export const prepareAggregateSessionCommand = Effect.fn(
  'prepareAggregateSessionCommand',
)(function* <CONTRACT extends IAggregateContractRelease>(props: {
  initialized: IInitializedAggregateSession;
  contractName: string;
  contract: CONTRACT | undefined;
  payload: unknown;
}) {
  const { initialized, contractName, contract, payload } = props;
  if (
    contract === undefined ||
    contract !==
      getAggregateSessionContract(initialized.sessionDefinition, contractName)
  ) {
    return yield* makeZerospinError('contract-not-found');
  }
  if (!isOrdinaryContract(contract)) {
    return yield* makeZerospinError('external-contract-kind-mismatch');
  }
  const decodedPayload = yield* validateAggregateSessionPayload({
    contract,
    payload,
    encodedClaims: initialized.encodedClaims,
  });
  const invocation = yield* prepareAggregateInvocation({
    contract,
    command: {
      commandName: contract.commandName,
      contractVersion: contract.version,
      payload: decodedPayload,
      aggregateId: initialized.aggregateId,
      aggregateName: initialized.sessionDefinition.aggregateName,
      aggregateVersion: initialized.sessionDefinition.aggregateVersion,
      kind: 'actor',
      actorName: initialized.sessionDefinition.actorName,
      actorVersion: initialized.sessionDefinition.actorVersion,
      claims: initialized.encodedClaims,
      sessionId: initialized.sessionId,
      sessionName: initialized.sessionDefinition.sessionName,
    },
    claims: initialized.claims,
  });
  return { contract, invocation };
});

export const validateAggregateSessionPayload = Effect.fn(
  'validateAggregateSessionPayload',
)(function* (props: {
  contract: IAggregateContractRelease;
  payload: unknown;
  encodedClaims: Readonly<Record<string, unknown>>;
}) {
  const { contract, payload, encodedClaims: claims } = props;
  const fields = protectedKeys(contract.payload);
  if (!fields.length) return yield* validateCurrentPayload(contract, payload);
  if (!Schema.is(SessionIdentityClaimsSchema)(claims)) {
    return yield* makeZerospinError('session-identity-binding-invalid');
  }
  const complete = yield* bindSessionPayload({
    contract,
    payload,
    fields,
    encodedIdentity: claims.identity,
    identityBindings: claims.identityBindings,
  });
  return yield* validateCurrentPayload(contract, complete);
});
