import { describe, expect, it } from '@effect/vitest';
import { RecordedServiceAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { SelectionBindingSchema } from '@zerospin/core/models/selectionBinding';
import { SelectionInputSchema } from '@zerospin/core/models/selectionInput';
import * as Schema from 'effect/Schema';

describe('Actor selection inputs', () => {
  it('admits zero only as the initial selection source position', () => {
    const initial = {
      _tag: 'Initial',
      sourceIndex: 0,
      changes: { upserted: [], deleted: [] },
    } as const;
    const codec = Schema.fromJsonString(SelectionInputSchema);
    expect(Schema.decodeSync(codec)(Schema.encodeSync(codec)(initial))).toEqual(
      initial,
    );
    expect(
      Schema.is(SelectionInputSchema)({
        ...initial,
        _tag: 'Delta',
        previousSourceIndex: 0,
      }),
    ).toBe(false);

    const command = {
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'recorded',
      source: 'team',
      operationIndex: 0,
      serviceName: 'users',
      serviceVersion: 1,
      commandName: 'refresh',
      contractVersion: 1,
      payload: '{}',
    };
    const accepts = Schema.is(RecordedServiceAdmissionSchema);
    expect(accepts({ ...command, sourceIndex: 1 })).toBe(true);
    expect(accepts({ ...command, sourceIndex: 0 })).toBe(false);
  });

  it('carries changes to different models under a single subscription binding', () => {
    const binding = {
      systemId: 'chatroom',
      aggregateName: 'team',
      aggregateVersion: 2,
      aggregateId: 'acme',
      serviceName: 'users',
      serviceVersion: 1,
      actorName: 'directoryPublisher',
      actorVersion: 1,
      namespace: 'directoryPublisher',
    };
    const delivery = Schema.fromJsonString(
      Schema.Struct({
        binding: SelectionBindingSchema,
        input: SelectionInputSchema,
      }),
    );
    const at = new Date('2026-01-01T00:00:00Z');
    const input = {
      _tag: 'Delta',
      sourceIndex: 42,
      previousSourceIndex: 40,
      changes: {
        upserted: [
          {
            id: 'inv_a',
            modelName: 'invitation',
            version: 1,
            createdAt: at,
            updatedAt: at,
            recipient: 'bob',
          },
        ],
        deleted: [{ id: 'mem_b', modelName: 'membership' }],
      },
    } as const;
    const encoded = Schema.encodeSync(delivery)({ binding, input });
    const decode = Schema.decodeSync(delivery, { onExcessProperty: 'error' });
    expect(decode(encoded)).toEqual({ binding, input });
    expect(() =>
      decode(
        JSON.stringify({
          binding: { ...binding, modelName: 'invitation' },
          input,
        }),
      ),
    ).toThrow();
  });
});
