import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';

import { PurchaseQuoteResult } from '../../../purchaseQuote';
import { marketplaceServiceReleaseV1 } from '../../../services/marketplace/marketplaceServiceReleaseV1';

import { applyPurchaseQuoteV1 } from './applyPurchaseQuoteV1';
import { getExternalPurchaseQuoteDefinitionV1 } from './getExternalPurchaseQuoteDefinitionV1';
import { quotePurchase } from './utils/quotePurchase';

export const getExternalPurchaseQuoteV1 =
  sdk.makeAggregateExternalContractRelease(
    getExternalPurchaseQuoteDefinitionV1,
    {
      serviceApis: {
        marketplace: {
          release: marketplaceServiceReleaseV1,
          methods: ['findQuoteProducts'],
        },
      },
      request: Effect.fn('getExternalPurchaseQuoteV1.request')(
        function* (props) {
          const {
            payload: { snapshot },
            serviceApis,
          } = props;
          const productIds = [
            ...new Set(snapshot.items.map(item => item.productId)),
          ];
          const products = yield* serviceApis.marketplace
            .findQuoteProducts({ productIds })
            .pipe(
              Effect.retry({
                times: 2,
                schedule: Schedule.spaced('250 millis'),
                while: failure => failure.code === 'service-api-read-failed',
              }),
            );
          return yield* Schema.decodeUnknownEffect(PurchaseQuoteResult)(
            quotePurchase({ snapshot, products }),
          ).pipe(
            Effect.mapError(cause =>
              sdk.makeZerospinError({
                code: 'shopping-purchase-quote-invalid',
                message: 'The catalog returned an invalid purchase quote.',
                cause: sdk.prettyUnknownFailure(cause),
              }),
            ),
          );
        },
      ),
      onSuccess: {
        contract: applyPurchaseQuoteV1,
        payload: ({ payload, response }) => ({
          snapshot: payload.snapshot,
          quote: response.state === 'quoted' ? response.quote : null,
        }),
      },
      onFailure: {
        contract: applyPurchaseQuoteV1,
        payload: ({ payload }) => ({ snapshot: payload.snapshot, quote: null }),
      },
    },
  );
