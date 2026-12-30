import { PublishableKey, ZerospinApiUrl } from '@zerospin/sdk';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

export const layer = Layer.mergeAll(
  Layer.succeed(
    ZerospinApiUrl,
    import.meta.env.VITE_ZEROSPIN_SYSTEM_URL ??
      'https://api.team-chatroom.zerospin.localhost',
  ),
  Layer.succeed(
    PublishableKey,
    Redacted.make(import.meta.env.VITE_ZEROSPIN_PUBLISHABLE_KEY ?? 'pk_dev'),
  ),
);
