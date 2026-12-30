import {
  compileDescriptor,
  PrimitiveKind,
  type IShape,
} from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { emptyObjectCheck } from '../utils/emptyObjectCheck.ts';

import type { IContractRelease } from './types.ts';

// Every replayer must read the same instant regardless of its local time zone.
export const CommandDate = Schema.String.check(
  Schema.isPattern(/(?:Z|[+-]\d{2}:\d{2})$/),
).pipe(Schema.decodeTo(Schema.DateFromString));

/** Unlike stored rows, command JSON carries dates as strings and can omit defaulted fields. */
export function makeCommandPayloadCodec(payload: IShape) {
  const fields = mapValues(payload, descriptor => {
    const field = compileDescriptor(descriptor);
    if (descriptor.kind !== PrimitiveKind.Date) return field.defaultedRowCodec;
    const date = descriptor.nullable ? Schema.NullOr(CommandDate) : CommandDate;
    const millis = descriptor.defaultValue?.getTime();
    return millis === undefined
      ? date
      : date.pipe(
          Schema.withDecodingDefaultTypeKey(
            Effect.sync(() => new Date(millis)),
          ),
        );
  });
  const shape = Schema.Struct(fields);
  return Schema.fromJsonString(
    Object.keys(fields).length ? shape : shape.check(emptyObjectCheck),
  );
}

/** Ordinary commands use authored fields. A continuation owns the complete frozen input. */
export function commandPayloadCodec(contract: IContractRelease) {
  return (
    contract.continuationCodec ?? makeCommandPayloadCodec(contract.payload)
  );
}
