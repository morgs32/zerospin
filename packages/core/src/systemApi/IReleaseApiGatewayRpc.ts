import type { RpcTarget } from 'capnweb';
import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

import type { IReleaseApiMethods, IReleaseApiRpc } from './IReleaseApiRpc.ts';

export const AggregateApiAddress = Schema.Struct({
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  aggregateId: Schema.NonEmptyString,
});

export const ServiceApiAddress = Schema.Struct({
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
});

export interface IReleaseApiGatewayRpc extends RpcTarget {
  getAggregateApi(
    address: typeof AggregateApiAddress.Type & { zerospinSecretKey: string },
  ): Promise<IReleaseApiRpc>;
  getServiceApi(
    address: typeof ServiceApiAddress.Type & { zerospinSecretKey: string },
  ): Promise<IReleaseApiRpc>;
}

/** Private InstanceRouter binding presented to an authored owner release. */
export interface IInstanceAggregateApiBinding {
  readAggregateApi(
    address: typeof AggregateApiAddress.Type,
    method: string,
    input: unknown,
  ): ReturnType<IReleaseApiMethods[string]>;
}
