import * as sdk from '@zerospin/sdk/browser';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

const zerospinSystemUrl = import.meta.env.VITE_ZEROSPIN_SYSTEM_URL;
const zerospinPublishableKey = import.meta.env.VITE_ZEROSPIN_PUBLISHABLE_KEY;

if (!zerospinSystemUrl) {
  throw new Error('Set VITE_ZEROSPIN_SYSTEM_URL for the shopping app.');
}

if (!zerospinPublishableKey) {
  throw new Error('Set VITE_ZEROSPIN_PUBLISHABLE_KEY for the shopping app.');
}

export const applicationLayer = Layer.mergeAll(
  Layer.succeed(sdk.ZerospinApiUrl, zerospinSystemUrl),
  Layer.succeed(sdk.PublishableKey, Redacted.make(zerospinPublishableKey)),
);
