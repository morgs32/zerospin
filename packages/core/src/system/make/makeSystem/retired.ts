import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';

export interface IRetiredRelease<RELEASE> {
  readonly _tag: 'RetiredRelease';
  readonly release: RELEASE;
}

/** Declare retirement at a System registration while preserving the release. */
export function retired<
  RELEASE extends IAnyAggregateRelease | IAnyServiceRelease,
>(release: RELEASE): IRetiredRelease<RELEASE> {
  return { _tag: 'RetiredRelease', release };
}
