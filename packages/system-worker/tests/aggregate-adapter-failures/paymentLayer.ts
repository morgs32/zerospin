import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';

export class PaymentProvider extends Context.Service<
  PaymentProvider,
  { readonly releaseVersion: number }
>()('PaymentProvider') {}

export const paymentLayer = (releaseVersion: number) =>
  Layer.succeed(PaymentProvider, { releaseVersion });
