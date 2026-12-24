import type * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';

import { makeRpcApi } from '../makeRpcApi/makeRpcApi.js';

import { Initialized } from './Initialized.js';
import { openSession } from './openSession/openSession.js';
import { renewSession } from './renewSession/renewSession.js';

/** Operations bound to the authenticated Actor and Aggregate instance. */
export class AggregateAccessApi extends makeRpcApi('AggregateAccessApi', {
  openSession,
  renewSession,
}) {
  constructor(access: Context.Service.Shape<typeof Initialized>) {
    super(Layer.succeed(Initialized, access));
  }
}
