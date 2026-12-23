import * as Data from 'effect/Data';

/** Only the Actor's explicit refusal ends a protected session. */
export class SessionAccessDenied extends Data.TaggedError(
  'SessionAccessDenied',
) {}
