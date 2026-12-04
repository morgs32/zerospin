import * as Context from 'effect/Context';

/** Lifetime of the incoming HTTP request or Cap’n Web transport. */
export class GatewayRequest extends Context.Service<
  GatewayRequest,
  { readonly signal: AbortSignal | undefined }
>()('GatewayApi.Request') {}
