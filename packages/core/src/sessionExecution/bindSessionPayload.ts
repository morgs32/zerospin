import { makeZerospinError, mapParseError } from '@zerospin/error';
import { compileDescriptor, type IShape } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IContractRelease } from '../contracts/types.ts';
import type { IIdentityBindings } from '../identity/IdentityBindingsSchema.ts';
import type { IIdentityField } from '../identity/makeIdentity.ts';
import type { IInferPayloadInput } from '../models/types.ts';

type IProtectedKeys<SHAPE extends IShape> = {
  [K in keyof SHAPE]: SHAPE[K] extends IIdentityField ? K : never;
}[keyof SHAPE];

/** Forbid protected keys even on an already typed object with extra properties. */
export type ISessionPayload<SHAPE extends IShape> = IInferPayloadInput<
  Omit<SHAPE, IProtectedKeys<SHAPE>>
> & {
  [K in IProtectedKeys<SHAPE>]?: never;
};

export const bindSessionPayload = Effect.fn('bindSessionPayload')(
  function* (props: {
    contract: IContractRelease;
    payload: unknown;
    fields: readonly string[];
    encodedIdentity: Readonly<Record<string, unknown>>;
    identityBindings: IIdentityBindings;
  }) {
    const { contract, payload, fields, encodedIdentity, identityBindings } =
      props;
    // Test presence before object spread, schema stripping, or default application.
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
    const grant = identityBindings[contract.commandName];
    if (!grant || grant.contractVersion !== contract.version) {
      return yield* makeZerospinError('session-identity-binding-invalid');
    }
    const complete: Record<string, unknown> = { ...payload };
    for (const field of fields) {
      const source = grant.identityBindings[field];
      const descriptor = contract.payload[field];
      if (!source || !descriptor || !Object.hasOwn(encodedIdentity, source)) {
        return yield* makeZerospinError('session-identity-binding-invalid');
      }
      complete[field] = yield* Schema.decodeUnknownEffect(
        compileDescriptor(descriptor).portableCodec,
      )(encodedIdentity[source]).pipe(
        mapParseError({
          code: 'session-identity-binding-invalid',
          prefix: 'Invalid identity-bound payload field',
        }),
      );
    }
    return complete;
  },
);
