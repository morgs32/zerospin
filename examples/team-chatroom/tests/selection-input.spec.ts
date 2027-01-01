import { describe, expect, it } from '@effect/vitest';
import { RecordedServiceAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { SelectionBindingSchema } from '@zerospin/core/models/selectionBinding';
import { SelectionInputSchema } from '@zerospin/core/models/selectionInput';
import * as Schema from 'effect/Schema';

describe('Actor selection inputs', () => {
  it('allows an initial selection at zero and requires deltas to advance', () => {
    const initial = {
      _tag: 'Initial',
      previousEndCommandId: null,
      sourceIndex: 0,
      changes: { upserted: [], deleted: [] },
    } as const;
    const codec = Schema.fromJsonString(SelectionInputSchema);
    expect(Schema.decodeSync(codec)(Schema.encodeSync(codec)(initial))).toEqual(
      initial,
    );
    expect(
      Schema.is(SelectionInputSchema)({
        _tag: 'Delta',
        sourceIndex: 0,
        previousSourceIndex: 0,
        changes: initial.changes,
      }),
    ).toBe(false);

    const command = {
      origin: 'operation',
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

  it('requires exact predecessor fields for the private transitions only', () => {
    const decode = Schema.decodeUnknownSync(SelectionInputSchema, {
      onExcessProperty: 'error',
    });
    const start = {
      _tag: 'Initial',
      sourceIndex: 5,
      changes: { upserted: [], deleted: [] },
    };
    const end = { _tag: 'End', sourceIndex: 5, startCommandId: 'cmd_start' };
    expect(decode({ ...start, previousEndCommandId: 'cmd_end' })).toEqual({
      ...start,
      previousEndCommandId: 'cmd_end',
    });
    expect(decode(end)).toEqual(end);
    expect(() => decode(start)).toThrow(/previousEndCommandId/);
    expect(() => decode({ ...start, previousEndCommandId: 'end' })).toThrow(
      /previousEndCommandId/,
    );
    expect(() => decode({ _tag: 'End', sourceIndex: 5 })).toThrow(
      /startCommandId/,
    );
    expect(() => decode({ ...end, startCommandId: null })).toThrow(
      /startCommandId/,
    );
    expect(() => decode({ ...end, changes: start.changes })).toThrow(/changes/);
    expect(() =>
      decode({
        ...start,
        _tag: 'Delta',
        previousSourceIndex: 0,
        previousEndCommandId: 'cmd_end',
      }),
    ).toThrow(/previousEndCommandId/);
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
