import * as Data from 'effect/Data';

/** An explicit policy denial is definitive. A failed read leaves access unknown. */
export class ActorAccessDenied extends Data.TaggedError('ActorAccessDenied') {}
