import { makeZerospinError, mapParseError } from '@zerospin/error';
import { compileDescriptor } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { isOrdinaryContract } from '../contracts/make/constructContractRelease.ts';
import { prepareAggregateInvocation } from '../contracts/prepare/prepareAggregateInvocation.ts';
import type { IAggregateContractRelease } from '../contracts/types.ts';
import { validateCurrentPayload } from '../contracts/validatePayload.ts';
import { protectedKeys } from '../identity/makeIdentity.ts';

import { getAggregateSessionContract } from './executionDefinition.ts';
import type { IInitializedAggregateSession } from './makeInitializedAggregateSession.ts';
import { SessionIdentityClaimsSchema } from './sessionIdentityBindings.ts';

/** Prepare input against the canonical contract and private admitted claims. */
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
  // Test presence before object spread, schema stripping, or default application.
  const fields = protectedKeys(contract.payload);
  let input = payload;
  if (fields.length) {
    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      return yield* makeZerospinError('validate-command-payload-failed');
    }
    if (fields.some(field => field in payload)) {
      return yield* makeZerospinError('session-protected-payload-field');
    }
    if (!Schema.is(SessionIdentityClaimsSchema)(claims)) {
      return yield* makeZerospinError('session-identity-binding-invalid');
    }
    const grant = claims.identityBindings[contract.commandName];
    if (!grant || grant.contractVersion !== contract.version) {
      return yield* makeZerospinError('session-identity-binding-invalid');
    }
    const complete: Record<string, unknown> = { ...payload };
    for (const field of fields) {
      const source = grant.identityBindings[field];
      const descriptor = contract.payload[field];
      if (!source || !descriptor || !Object.hasOwn(claims.identity, source)) {
        return yield* makeZerospinError('session-identity-binding-invalid');
      }
      complete[field] = yield* Schema.decodeUnknownEffect(
        compileDescriptor(descriptor).portableCodec,
      )(claims.identity[source]).pipe(
        mapParseError({
          code: 'session-identity-binding-invalid',
          prefix: 'Invalid authenticated payload field',
        }),
      );
    }
    input = complete;
  }
  return yield* validateCurrentPayload(contract, input);
});
