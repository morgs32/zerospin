import { describe, expect, it } from '@effect/vitest';
import * as Schema from 'effect/Schema';

import {
  AggregatePublisherSubscriptionPayloads,
  ServicePublisherSubscriptionPayloads,
} from './selectionInput.ts';

const options = { onExcessProperty: 'error' } as const;
const subscription = 'memberProfilePublisher';
const sourceAggregateId = 'red';

describe('version-1 subscription payloads', () => {
  it('accepts an empty start and round-trips selected attributes and timestamps', () => {
    const codec = ServicePublisherSubscriptionPayloads.startSubscription;
    const decode = Schema.decodeUnknownSync(codec, options);
    expect(decode({ subscription, rows: [] })).toEqual({
      subscription,
      rows: [],
    });

    const timestamp = '2026-12-30T12:34:56.000Z';
    const payload = {
      subscription,
      rows: [
        {
          id: 'profile_alice',
          modelName: 'profile',
          version: 2,
          createdAt: timestamp,
          updatedAt: timestamp,
          displayName: 'Alice',
        },
      ],
    };
    const decoded = decode(payload);
    expect(decoded.rows[0]?.createdAt).toEqual(new Date(timestamp));
    expect(Schema.encodeSync(codec)(decoded)).toEqual(payload);
    expect(() => decode({ ...payload, sourceIndex: 0 })).toThrow(
      /Expected no excess property[\s\S]*sourceIndex/,
    );
  });

  const delta = {
    subscription,
    previousSourceIndex: 0,
    upserted: [],
    deleted: [{ id: 'profile_alice', modelName: 'profile' }],
  };
  it.each([
    {
      command: 'startSubscription',
      codec: AggregatePublisherSubscriptionPayloads.startSubscription,
      payload: { subscription, rows: [] },
    },
    {
      command: 'applySubscriptionDelta',
      codec: AggregatePublisherSubscriptionPayloads.applySubscriptionDelta,
      payload: delta,
    },
    {
      command: 'endSubscription',
      codec: AggregatePublisherSubscriptionPayloads.endSubscription,
      payload: { subscription },
    },
  ])('requires an Aggregate source for $command', ({ codec, payload }) => {
    const decode = Schema.decodeUnknownSync(codec, options);
    expect(decode({ ...payload, sourceAggregateId })).toEqual({
      ...payload,
      sourceAggregateId,
    });
    expect(() => decode(payload)).toThrow(
      /Missing key[\s\S]*sourceAggregateId/,
    );
  });

  it('rejects a negative predecessor position', () => {
    const decode = Schema.decodeUnknownSync(
      AggregatePublisherSubscriptionPayloads.applySubscriptionDelta,
      options,
    );
    expect(() =>
      decode({ ...delta, sourceAggregateId, previousSourceIndex: -1 }),
    ).toThrow(/greater than or equal to 0[\s\S]*previousSourceIndex/);
  });
});
