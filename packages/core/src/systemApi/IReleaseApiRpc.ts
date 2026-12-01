import type { IZerospinOutcome } from '@zerospin/error';
import type { RpcTarget } from 'capnweb';

/** RPC methods bound to the exact release issuing the capability. */
export type IReleaseApiMethods = Readonly<
  Record<
    string,
    (input: unknown) => Promise<IZerospinOutcome<unknown, unknown>>
  >
>;

export type IReleaseApiRpc = RpcTarget & IReleaseApiMethods;
