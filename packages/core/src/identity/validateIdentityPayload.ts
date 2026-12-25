import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAnyActorRelease } from '../actor/types.ts';
import { Unrecorded, UnrecordedFact } from '../actor/Unrecorded.ts';
import type { IContractRelease } from '../contracts/types.ts';

import { IdentityBindingsSchema } from './IdentityBindingsSchema.ts';
import { protectedKeys } from './makeIdentity.ts';

const RecordSchema = Schema.Record(Schema.String, Schema.Unknown);

/** Verify the submitted values against the release's grant without rewriting the input. */
export const validateIdentityPayload = Effect.fn('validateIdentityPayload')(
  function* (props: {
    actor: Pick<IAnyActorRelease<'aggregate' | 'service'>, 'identityBindings'>;
    requireBindings?: boolean;
    contract: IContractRelease;
    claims: Readonly<Record<string, unknown>>;
    payload: unknown;
  }) {
    const { actor, contract, claims, payload } = props;
    const keys = protectedKeys(contract.payload);
    if (!keys.length) return;
    const grant = actor.identityBindings?.[contract.commandName];
    const { identity, identityBindings } = claims;
    if (
      !grant ||
      grant.contractVersion !== contract.version ||
      ((props.requireBindings ?? true) &&
        (!Schema.is(IdentityBindingsSchema)(identityBindings) ||
          !isEqual(identityBindings[contract.commandName], grant)))
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    // A known mismatch stops replay even when another binding was never recorded.
    let unrecorded = false;
    if (
      !Schema.is(RecordSchema)(identity) ||
      !Schema.is(RecordSchema)(payload) ||
      keys.some(key => {
        const source = grant.identityBindings[key];
        if (
          source === undefined ||
          !Object.hasOwn(identity, source) ||
          !Object.hasOwn(payload, key)
        ) {
          return true;
        }
        if (identity[source] !== Unrecorded) {
          return !isEqual(payload[key], identity[source]);
        }
        unrecorded = true;
        return false;
      })
    ) {
      return yield* makeZerospinError(
        props.requireBindings === false
          ? 'command-payload-identity-mismatch'
          : 'aggregate-session-command-identity-mismatch',
      );
    }
    if (unrecorded) return yield* Effect.die(new UnrecordedFact());
  },
);
