import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { RpcTarget } from 'cloudflare:workers';

import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';

/** A capability for one exact projection. Only its owner VersionChain can enroll or advance the subscription. */
export class AgentProjectionReceiver<Row> extends RpcTarget {
  readonly #receivePage: (
    page: IFanoutDelivery<Row>,
  ) => Promise<IRpcEnvelope<void, IZerospinErrorJson>>;

  constructor(
    receivePage: (
      page: IFanoutDelivery<Row>,
    ) => Promise<IRpcEnvelope<void, IZerospinErrorJson>>,
  ) {
    super();
    this.#receivePage = receivePage;
  }

  receive(page: IFanoutDelivery<Row>) {
    return this.#receivePage(page);
  }
}
